import React, { useState, useMemo, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowDownRight,
  ArrowUpRight,
  Plus,
  Search,
  Edit3,
  Trash2,
  Image as ImageIcon,
  EyeOff,
  Eye,
  Filter,
  CheckCircle2,
  X,
  Save,
  LayoutGrid,
  List,
  Camera,
  Tag,
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  CircleHelp,
  Download,
  Upload,
  FileSpreadsheet,
  Minus,
} from "lucide-react";
import Categorias from "./Categorias";
import defaultImg from "../../public/default.png";
import {
  removeStorageObjectIfUnused,
  supabase,
} from "../../src/lib/supabaseClient";
import { compressCanvasToImage } from "../../src/lib/imageCompression";
import { useAuth } from "../../src/components/AuthContext";
import { buildProductOptionGroups } from "../../src/lib/productOptions";
import {
  downloadProductTemplate,
  parseProductWorkbook,
} from "../../src/lib/productSpreadsheet";
import ImageCropEditor from "./ImageCropEditor";
import SubLoading from "./SubLoading";

const PRODUCT_RENDER_BATCH_SIZE = 40;
const PRODUCT_BULK_BATCH_SIZE = 100;

const chunkArray = (items, size) => {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const formatSentenceText = (value) => {
  const text = String(value ?? "").toLowerCase();
  return text.replace(
    /(^\s*|[.!?]\s+)(\S)/g,
    (_, prefix, letter) => `${prefix}${letter.toUpperCase()}`,
  );
};

const formatStoredText = (value) =>
  formatSentenceText(String(value ?? "").trim());

const formatProductName = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(
      /(^|\s)(\S)/g,
      (_, separator, letter) => `${separator}${letter.toUpperCase()}`,
    );

const formatProductNameForStorage = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(
      /(^|\s)(\S)/g,
      (_, separator, letter) => `${separator}${letter.toUpperCase()}`,
    );

const formatStockQuantity = (value) =>
  new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(
    Number(value) || 0,
  );

const isProductLowStock = (product) =>
  Number(product.stock) > 0 &&
  Number(product.minStock) > 0 &&
  Number(product.stock) <= Number(product.minStock);

const isProductSoldOut = (product, inventoryEnabled) =>
  product.isSoldOut || (inventoryEnabled && Number(product.stock) <= 0);

const formatSentenceInput = (value) => {
  return formatSentenceText(value);
};

const normalizeProductMatchName = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es-CO")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const getNameSimilarity = (left, right) => {
  if (!left || !right) return 0;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    let diagonal = previous[0];
    previous[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const above = previous[column];
      previous[column] = Math.min(
        previous[column] + 1,
        previous[column - 1] + 1,
        diagonal + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length);
};

const findSimilarProducts = (importedProducts, products) =>
  importedProducts.flatMap((importedProduct) => {
    const productId = String(importedProduct.id || "").trim();
    if (
      productId &&
      products.some((product) => String(product.id) === productId)
    ) {
      return [];
    }
    const importedName = normalizeProductMatchName(importedProduct.name);
    const matches = products
      .map((existingProduct) => {
        const existingName = normalizeProductMatchName(existingProduct.name);
        const exact = importedName === existingName;
        const similarity = getNameSimilarity(importedName, existingName);
        return {
          importedName: importedProduct.name,
          existingName: existingProduct.name,
          exact,
          similarity,
        };
      })
      .filter(
        (match) =>
          !match.exact &&
          Math.min(
            normalizeProductMatchName(match.importedName).length,
            normalizeProductMatchName(match.existingName).length,
          ) >= 6 &&
          match.similarity >= 0.82,
      )
      .sort(
        (left, right) =>
          Number(right.exact) - Number(left.exact) ||
          right.similarity - left.similarity,
      );
    return matches.slice(0, 1);
  });

function mapLoadedOptionGroup(group) {
  return {
    id: group.id,
    name: formatSentenceInput(group.name || ""),
    description: formatSentenceInput(group.description || ""),
    is_required: Boolean(group.is_required),
    selection_type: group.selectionType || "single",
    min_selections: group.minSelections ?? 0,
    max_selections: group.maxSelections ?? null,
    price_mode: group.priceMode || "sum",
    max_extra_price: group.maxExtraPrice ?? "",
    order_index: Number(group.order || 0),
    items: (group.opciones || []).map((item) => ({
      id: item.id,
      nombre: formatSentenceInput(item.nombre || ""),
      precio_extra: Number(item.precio_extra || 0),
      order_index: Number(item.order || 0),
      childGroups: (item.grupos || []).map(mapLoadedOptionGroup),
    })),
  };
}

const getCatalogCacheKey = (businessId) =>
  `productos-catalog-cache-${businessId}`;

const readCatalogCache = (businessId) => {
  try {
    const cached = localStorage.getItem(getCatalogCacheKey(businessId));
    if (!cached) return null;
    const parsed = JSON.parse(cached);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    console.warn("No se pudo leer el caché del catálogo:", error);
    return null;
  }
};

const writeCatalogCache = (businessId, catalog) => {
  try {
    localStorage.setItem(
      getCatalogCacheKey(businessId),
      JSON.stringify(catalog),
    );
  } catch (error) {
    console.warn("No se pudo guardar el caché del catálogo:", error);
  }
};

const handleImageError = (e) => {
  e.target.onerror = null; // Previene bucles infinitos si la imagen por defecto también falla
  e.target.src = defaultImg;
};

const FieldHelp = ({ title, description, example }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState(null);

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={`Ayuda: ${title}`}
        aria-expanded={isOpen}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (isOpen) {
            setIsOpen(false);
            return;
          }
          const bounds = event.currentTarget.getBoundingClientRect();
          const popoverWidth = Math.min(224, window.innerWidth - 16);
          setPosition({
            top: Math.min(bounds.bottom + 4, window.innerHeight - 160),
            left: Math.max(
              8,
              Math.min(bounds.left, window.innerWidth - popoverWidth - 8),
            ),
          });
          setIsOpen(true);
        }}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-neutral-500 transition hover:bg-violet-400/10 hover:text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
      >
        <CircleHelp size={14} />
      </button>
      {isOpen && (
        <span
          role="note"
          style={{
            position: "fixed",
            top: position?.top,
            left: position?.left,
            width: "min(14rem, calc(100vw - 1rem))",
          }}
          className="z-[100] block rounded-xl border border-violet-400/20 bg-neutral-900 p-3 text-left normal-case tracking-normal text-neutral-300 shadow-xl"
        >
          <span className="block text-[10px] font-semibold text-white">
            {title}
          </span>
          <span className="mt-1 block text-[10px] leading-4 text-neutral-400">
            {description}
          </span>
          <span className="mt-2 block text-[10px] leading-4 text-violet-200">
            Ejemplo: {example}
          </span>
        </span>
      )}
    </span>
  );
};

const OptionFieldLabel = ({ children, title, description, example }) => (
  <div className="mb-1 flex items-center gap-1.5 text-[9px] font-black uppercase tracking-widest text-neutral-500">
    <span>{children}</span>
    <FieldHelp title={title} description={description} example={example} />
  </div>
);

const Productos = ({ section = "productos" }) => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // ========== ESTADO COMPARTIDO ==========
  const [categories, setCategories] = useState([]);
  const [categoryRecords, setCategoryRecords] = useState([]);
  const [units, setUnits] = useState([]);
  const [businessId, setBusinessId] = useState(null);
  const [inventoryEnabled, setInventoryEnabled] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [savingProduct, setSavingProduct] = useState(false);
  const [quickCategoryOpen, setQuickCategoryOpen] = useState(false);
  const [quickCategoryName, setQuickCategoryName] = useState("");
  const [savingQuickCategory, setSavingQuickCategory] = useState(false);
  const [updatingStockIds, setUpdatingStockIds] = useState(new Set());

  const handleUpdateCategories = async (newCategories) => {
    const records = newCategories.map((category) => ({
      id: category.id,
      business_id: category.business_id || businessId,
      name: category.name,
      order_index: Number(category.order_index || 0),
      printer_id: category.printer_id || null,
      is_visible_in_shop: category.is_visible_in_shop !== false,
      is_visible_in_pos: category.is_visible_in_pos !== false,
    }));
    const { error } = await supabase.from("categories_shop").upsert(records);
    if (error) {
      console.error("Error guardando categorías:", error);
      alert("No se pudieron guardar los cambios de las categorías.");
      return false;
    }

    setCategoryRecords(records);
    setCategories(records.map((category) => category.name));
    const cachedCatalog = readCatalogCache(businessId);
    if (cachedCatalog) {
      writeCatalogCache(businessId, {
        ...cachedCatalog,
        categories: records.map((category) => category.name),
        categoryRecords: records,
      });
    }
    return true;
  };

  const handleQuickCategoryCreate = async () => {
    const name = formatProductNameForStorage(quickCategoryName);
    if (!businessId || !name) {
      alert("Escribe el nombre de la categoría.");
      return;
    }

    const existingCategory = categoryRecords.find(
      (category) => category.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (existingCategory) {
      setFormData((current) => ({
        ...current,
        categoryId: existingCategory.id,
        category: existingCategory.name,
      }));
      setCategorySearch(existingCategory.name);
      setQuickCategoryName("");
      setQuickCategoryOpen(false);
      return;
    }

    setSavingQuickCategory(true);
    const orderIndex =
      Math.max(
        -1,
        ...categoryRecords.map((category) =>
          Number(category.order_index ?? 0),
        ),
      ) + 1;
    const { data, error } = await supabase
      .from("categories_shop")
      .insert({
        business_id: businessId,
        name,
        order_index: orderIndex,
        is_visible_in_shop: true,
        is_visible_in_pos: true,
      })
      .select(
        "id,business_id,name,order_index,created_at,is_visible_in_shop,is_visible_in_pos",
      )
      .single();

    if (error) {
      console.error("Error creando categoría rápida:", error);
      alert(
        error.code === "23505"
          ? "Ya existe una categoría con ese nombre."
          : "No se pudo crear la categoría. Intenta nuevamente.",
      );
      setSavingQuickCategory(false);
      return;
    }

    const nextCategoryRecords = [...categoryRecords, data];
    setCategoryRecords(nextCategoryRecords);
    setCategories(nextCategoryRecords.map((category) => category.name));
    setFormData((current) => ({
      ...current,
      categoryId: data.id,
      category: data.name,
    }));
    setCategorySearch(data.name);
    const cachedCatalog = readCatalogCache(businessId);
    if (cachedCatalog) {
      writeCatalogCache(businessId, {
        ...cachedCatalog,
        categories: nextCategoryRecords.map((category) => category.name),
        categoryRecords: nextCategoryRecords,
      });
    }
    setQuickCategoryName("");
    setQuickCategoryOpen(false);
    setSavingQuickCategory(false);
  };

  // ======= NUEVA FUNCIÓN AGREGADA PARA LA ELIMINACIÓN EN CASCADA =======
  const handleDeleteCategoryCascade = async (categoryId, targetCategoryId = null) => {
    const category = categoryRecords.find((item) => item.id === categoryId);
    const { data: categoryProducts, error: productsError } = await supabase
      .from("products")
      .select("id,image_url")
      .eq("category_id", categoryId)
      .eq("business_id", businessId);

    if (productsError) {
      console.error(
        "Error consultando productos de la categoría:",
        productsError,
      );
      alert("No se pudieron consultar los productos de la categoría");
      return;
    }
    const productIds = (categoryProducts || []).map((product) => product.id);
    if (targetCategoryId) {
      const targetCategory = categoryRecords.find(
        (item) => item.id === targetCategoryId,
      );
      if (!targetCategory) {
        alert("La categoría destino ya no existe.");
        return;
      }

      if (productIds.length > 0) {
        const { error: moveProductsError } = await supabase
          .from("products")
          .update({ category_id: targetCategoryId })
          .in("id", productIds)
          .eq("business_id", businessId);

        if (moveProductsError) {
          console.error(
            "Error moviendo productos a otra categoría:",
            moveProductsError,
          );
          alert("No se pudieron mover los productos a la categoría seleccionada");
          return;
        }
      }
    } else if (productIds.length > 0) {
      const { error: deleteProductsError } = await supabase
        .from("products")
        .delete()
        .in("id", productIds)
        .eq("business_id", businessId);

      if (deleteProductsError) {
        console.error(
          "Error eliminando productos de la categoría:",
          deleteProductsError,
        );
        alert("No se pudieron eliminar los productos de la categoría");
        return;
      }

      const imageUrls = [
        ...new Set((categoryProducts || []).map((product) => product.image_url)),
      ].filter(Boolean);
      const cleanupResults = await Promise.allSettled(
        imageUrls.map((imageUrl) =>
          removeStorageObjectIfUnused("business-assets", imageUrl),
        ),
      );
      const cleanupFailures = cleanupResults.filter(
        (result) => result.status === "rejected",
      );
      cleanupFailures.forEach((result) =>
        console.error(
          "No se pudo limpiar imagen de producto de la categoría:",
          result.reason,
        ),
      );
      if (cleanupFailures.length > 0) {
        alert(
          `Los productos se eliminaron, pero no se pudieron borrar ${cleanupFailures.length} imagen(es) de Supabase Storage.`,
        );
      }
    }

    const { error: categoryError } = await supabase
      .from("categories_shop")
      .delete()
      .eq("id", categoryId)
      .eq("business_id", businessId);

    if (categoryError) {
      console.error("Error eliminando categoría:", categoryError);
      alert("No se pudo eliminar la categoría");
      return;
    }

    setProducts((current) =>
      targetCategoryId
        ? current.map((product) =>
            product.categoryId === categoryId
              ? { ...product, categoryId: targetCategoryId }
              : product,
          )
        : current.filter((product) => product.categoryId !== categoryId),
    );
    setCategoryRecords((current) =>
      current.filter((item) => item.id !== categoryId),
    );
    setCategories((current) =>
      current.filter((categoryName) => categoryName !== category?.name),
    );
    return true;
  };

  // ========== ESTADO PARA PRODUCTOS ==========
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [productType, setProductType] = useState(null);
  const [viewMode, setViewMode] = useState("grid");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState("todos");
  const [filterStatus, setFilterStatus] = useState("todos");
  const [editingId, setEditingId] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);
  const [bulkPermanentDeleteConfirm, setBulkPermanentDeleteConfirm] =
    useState(false);
  const [sortBy, setSortBy] = useState("order");
  const [visibleProductCount, setVisibleProductCount] = useState(
    PRODUCT_RENDER_BATCH_SIZE,
  );
  const productListSentinelRef = useRef(null);
  const [selectedProducts, setSelectedProducts] = useState(new Set());
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [bulkActionsOpen, setBulkActionsOpen] = useState(false);
  const [bulkStockEditorOpen, setBulkStockEditorOpen] = useState(false);
  const [bulkStockValue, setBulkStockValue] = useState("");
  const [isUpdatingBulkStock, setIsUpdatingBulkStock] = useState(false);
  const [isDownloadingProductTemplate, setIsDownloadingProductTemplate] =
    useState(false);
  const [isImportingProducts, setIsImportingProducts] = useState(false);
  const [spreadsheetResult, setSpreadsheetResult] = useState(null);
  const [spreadsheetCategoryFilter, setSpreadsheetCategoryFilter] =
    useState("todas");
  const [spreadsheetCategoryEdit, setSpreadsheetCategoryEdit] = useState(null);
  const [spreadsheetSearchQuery, setSpreadsheetSearchQuery] = useState("");
  const [similarProductsConfirmed, setSimilarProductsConfirmed] =
    useState(false);
  const productSpreadsheetInputRef = useRef(null);
  const productModalScrollRef = useRef(null);

  // Estado del formulario
  const [formData, setFormData] = useState({
    name: "",
    categoryId: "",
    category: "",
    price: "",
    description: "",
    stock: 0,
    minStock: 0,
    unitId: "",
    image: "",
  });
  const [categorySearch, setCategorySearch] = useState("");
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState(false);
  const filteredCategoryRecords = useMemo(() => {
    const query = normalizeProductMatchName(categorySearch);
    return categoryRecords.filter(
      (category) =>
        !query || normalizeProductMatchName(category.name).includes(query),
    );
  }, [categoryRecords, categorySearch]);
  const [initialProductFormSnapshot, setInitialProductFormSnapshot] =
    useState(null);
  const [imageEditor, setImageEditor] = useState(null);
  const [imageEditorError, setImageEditorError] = useState("");
  const [isProductImageDragging, setIsProductImageDragging] = useState(false);
  const [draggingCardImageId, setDraggingCardImageId] = useState(null);
  const [directImageProductId, setDirectImageProductId] = useState(null);
  const [savingCardImage, setSavingCardImage] = useState(false);
  const [optionGroups, setOptionGroups] = useState([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [expandedOptionGroups, setExpandedOptionGroups] = useState(new Set());
  const [availableIngredients, setAvailableIngredients] = useState([]);
  const [selectedIngredients, setSelectedIngredients] = useState([]);
  const [expandedIngredientCategories, setExpandedIngredientCategories] =
    useState(new Set());
  const [inventoryCategories, setInventoryCategories] = useState([]);
  const [quickInventoryForm, setQuickInventoryForm] = useState(null);
  const [quickInventoryCategoryLocked, setQuickInventoryCategoryLocked] =
    useState(false);
  const [quickInventoryCategoryName, setQuickInventoryCategoryName] =
    useState("");
  const [quickInventoryItem, setQuickInventoryItem] = useState({
    name: "",
    categoryId: "",
    unit: "",
    stock: "",
  });
  const [savingQuickInventory, setSavingQuickInventory] = useState(false);
  const [quickInventoryError, setQuickInventoryError] = useState("");
  const stockInputRef = useRef(null);
  const focusStockOnOpen = useRef(false);

  useEffect(() => {
    if (!isModalOpen) return;

    const backgroundMain = document.querySelector("main.overflow-y-auto");
    const previousBodyOverflow = document.body.style.overflow;
    const previousMainOverflow = backgroundMain?.style.overflowY;

    document.body.style.overflow = "hidden";
    if (backgroundMain) backgroundMain.style.overflowY = "hidden";
    if (productModalScrollRef.current) {
      productModalScrollRef.current.scrollTop = 0;
    }

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      if (backgroundMain) {
        backgroundMain.style.overflowY = previousMainOverflow || "";
      }
    };
  }, [isModalOpen]);

  // Estado inicial del catálogo
  const [products, setProducts] = useState([]);

  useEffect(
    () => () => {
      if (imageEditor?.url) URL.revokeObjectURL(imageEditor.url);
    },
    [imageEditor?.url],
  );

  const mapProduct = (product, categoryMap) => ({
    ...product,
    categoryId: product.category_id || "",
    category: categoryMap[product.category_id] || "Sin categoría",
    price: Number(product.price || 0),
    stock: Number(product.stock || 0),
    minStock: Number(product.min_stock || 0),
    orderIndex: Number(product.order_index || 0),
    isActive: product.is_active !== false && product.is_active !== "false",
    isSoldOut: product.is_sold_out === true || product.is_sold_out === "true",
    image: product.image_url || "",
    unitId: product.unit_id || "",
  });

  useEffect(() => {
    const loadProducts = async () => {
      if (!user?.id) {
        setProducts([]);
        setLoadingProducts(false);
        return;
      }

      setLoadingProducts(true);
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("business_id")
        .eq("id", user.id)
        .maybeSingle();

      if (profileError || !profile?.business_id) {
        setBusinessId(null);
        setInventoryEnabled(false);
        setProducts([]);
        setLoadingProducts(false);
        return;
      }
      setBusinessId(profile.business_id);
      setInventoryEnabled(false);

      const { data: planAccess, error: planAccessError } = await supabase.rpc(
        "get_business_plan_access",
      );
      if (planAccessError) {
        console.error("Error consultando acceso al inventario:", planAccessError);
        setInventoryEnabled(true);
      } else {
        setInventoryEnabled(Boolean(planAccess?.inventory_enabled));
      }
      const hasInventoryAccess = planAccessError
        ? true
        : Boolean(planAccess?.inventory_enabled);

      const cachedCatalog = readCatalogCache(profile.business_id);
      if (
        Array.isArray(cachedCatalog?.categories) &&
        Array.isArray(cachedCatalog?.products)
      ) {
        setCategoryRecords(cachedCatalog.categoryRecords || []);
        setCategories(cachedCatalog.categories);
        setProducts(cachedCatalog.products);
        setAvailableIngredients(cachedCatalog.ingredients || []);
        setInventoryCategories(cachedCatalog.inventoryCategories || []);
        setLoadingProducts(false);
      }

      const [
        { data: categoriesData },
        { data: productsData, error },
        { data: ingredientsData, error: ingredientsError },
        { data: ingredientCategoriesData, error: ingredientCategoriesError },
        { data: unitsData, error: unitsError },
      ] = await Promise.all([
        supabase
          .from("categories_shop")
          .select(
            "id, business_id, name, order_index, printer_id, created_at, is_visible_in_shop, is_visible_in_pos",
          )
          .eq("business_id", profile.business_id)
          .order("order_index", { ascending: true })
          .order("created_at", { ascending: true }),
        supabase
          .from("products")
          .select("*")
          .eq("business_id", profile.business_id)
          .order("order_index", { ascending: true }),
        hasInventoryAccess
          ? supabase
              .from("inventory_items")
              .select("id, name, unit, stock, category_id")
              .eq("business_id", profile.business_id)
              .eq("is_active", true)
              .order("name", { ascending: true })
          : Promise.resolve({ data: [], error: null }),
        hasInventoryAccess
          ? supabase
              .from("inventory_categories")
              .select("id, name")
              .eq("business_id", profile.business_id)
              .order("name", { ascending: true })
          : Promise.resolve({ data: [], error: null }),
        supabase
          .from("units")
          .select("id,name,description,allows_fraction,is_active")
          .eq("is_active", true)
          .order("name", { ascending: true }),
      ]);

      if (unitsError) {
        console.error("Error cargando unidades de producto:", unitsError);
        alert("No se pudieron cargar las unidades. Intenta nuevamente.");
      } else {
        setUnits(unitsData || []);
      }

      if (error || ingredientsError || ingredientCategoriesError) {
        console.error(
          "Error cargando productos o insumos:",
          error || ingredientsError || ingredientCategoriesError,
        );
        if (!Array.isArray(cachedCatalog?.products)) {
          setProducts([]);
        }
      } else {
        const records = categoriesData || [];
        const categoryMap = Object.fromEntries(
          records.map((category) => [category.id, category.name]),
        );
        setCategoryRecords(records);
        setCategories(records.map((category) => category.name));
        const normalizedProducts = (productsData || []).map((product) =>
          mapProduct(product, categoryMap),
        );
        setProducts(normalizedProducts);
        const ingredientCategoryMap = Object.fromEntries(
          (ingredientCategoriesData || []).map((category) => [
            category.id,
            category.name,
          ]),
        );
        setInventoryCategories(ingredientCategoriesData || []);
        const normalizedIngredients = (ingredientsData || []).map(
          (ingredient) => ({
            ...ingredient,
            categoryName:
              ingredientCategoryMap[ingredient.category_id] || "Sin categoría",
          }),
        );
        setAvailableIngredients(normalizedIngredients);
        writeCatalogCache(profile.business_id, {
          categories: records.map((category) => category.name),
          categoryRecords: records,
          products: normalizedProducts,
          ingredients: normalizedIngredients,
          inventoryCategories: ingredientCategoriesData || [],
        });
      }

      setLoadingProducts(false);
    };

    loadProducts();
  }, [user]);

  const inventoryIngredientSections = useMemo(() => {
    const sectionsById = new Map();
    const sections = inventoryCategories.map((category) => {
      const section = {
        id: category.id,
        name: category.name,
        ingredients: [],
      };
      sectionsById.set(category.id, section);
      return section;
    });
    const uncategorized = {
      id: "uncategorized",
      name: "Sin categoría",
      ingredients: [],
    };

    availableIngredients.forEach((ingredient) => {
      const section =
        sectionsById.get(ingredient.category_id) || uncategorized;
      section.ingredients.push(ingredient);
    });

    if (uncategorized.ingredients.length > 0) {
      sections.push(uncategorized);
    }

    return sections;
  }, [availableIngredients, inventoryCategories]);
  const selectedIngredientsById = useMemo(
    () =>
      new Map(
        selectedIngredients.map((item) => [item.inventoryItemId, item]),
      ),
    [selectedIngredients],
  );

  const saveInventoryCategoryQuick = async (event) => {
    event.preventDefault();
    const name = String(quickInventoryCategoryName || "")
      .trim()
      .toUpperCase();
    if (!businessId || !name || savingQuickInventory) return;

    const existing = inventoryCategories.find(
      (category) => category.name.trim().toUpperCase() === name,
    );
    if (existing) {
      setExpandedIngredientCategories((current) =>
        new Set(current).add(existing.id),
      );
      setQuickInventoryError("");
      setQuickInventoryForm(null);
      setQuickInventoryCategoryName("");
      return;
    }

    setSavingQuickInventory(true);
    setQuickInventoryError("");
    let result;
    try {
      result = await supabase
        .from("inventory_categories")
        .insert({ business_id: businessId, name })
        .select("id,name")
        .single();
    } catch (error) {
      console.error("Error creando categoría rápida de inventario:", error);
      setQuickInventoryError(
        "No se pudo conectar para crear la categoría. Intenta nuevamente.",
      );
      setSavingQuickInventory(false);
      return;
    }
    const { data, error } = result;

    if (error) {
      console.error("Error creando categoría rápida de inventario:", error);
      setQuickInventoryError(
        error.code === "23505"
          ? "Esa categoría ya existe."
          : "No se pudo crear la categoría. Intenta nuevamente.",
      );
      setSavingQuickInventory(false);
      return;
    }

    const nextCategories = [...inventoryCategories, data].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    setInventoryCategories(nextCategories);
    setExpandedIngredientCategories((current) =>
      new Set(current).add(data.id),
    );
    const cachedCatalog = readCatalogCache(businessId);
    if (cachedCatalog) {
      writeCatalogCache(businessId, {
        ...cachedCatalog,
        inventoryCategories: nextCategories,
      });
    }
    setQuickInventoryCategoryName("");
    setQuickInventoryError("");
    setQuickInventoryCategoryLocked(false);
    setQuickInventoryForm(null);
    setSavingQuickInventory(false);
  };

  const saveInventoryItemQuick = async (event) => {
    event.preventDefault();
    const name = String(quickInventoryItem.name || "")
      .trim()
      .toUpperCase();
    const unit = String(quickInventoryItem.unit || "").trim().toUpperCase();
    const initialStock = Number(quickInventoryItem.stock);
    if (
      !businessId ||
      !name ||
      !quickInventoryItem.categoryId ||
      !unit ||
      quickInventoryItem.stock === "" ||
      !Number.isFinite(initialStock) ||
      initialStock < 0
    ) {
      setQuickInventoryError(
        "Completa el nombre, la categoría, la unidad y un stock válido.",
      );
      return;
    }
    if (savingQuickInventory) return;

    setSavingQuickInventory(true);
    setQuickInventoryError("");
    let result;
    try {
      result = await supabase
        .from("inventory_items")
        .insert({
          business_id: businessId,
          name,
          category_id: quickInventoryItem.categoryId,
          stock: 0,
          unit,
          min_stock: 10,
          price: 0,
          is_active: true,
        })
        .select("id,name,unit,stock,category_id")
        .single();
    } catch (error) {
      console.error("Error creando insumo rápido:", error);
      setQuickInventoryError(
        "No se pudo conectar para crear el insumo. Intenta nuevamente.",
      );
      setSavingQuickInventory(false);
      return;
    }
    const { data, error } = result;

    if (error) {
      console.error("Error creando insumo rápido:", error);
      setQuickInventoryError(
        error.code === "23505"
          ? "Ya existe un insumo con ese nombre."
          : "No se pudo crear el insumo. Intenta nuevamente.",
      );
      setSavingQuickInventory(false);
      return;
    }

    let savedStock = 0;
    if (initialStock > 0) {
      let adjustment;
      try {
        adjustment = await supabase.rpc("adjust_inventory_stock", {
          p_item_id: data.id,
          p_quantity_delta: initialStock,
          p_reason: "initial_stock",
          p_notes: "Stock inicial desde creación rápida de insumo",
        });
      } catch (stockError) {
        console.error("Error registrando stock inicial del insumo:", stockError);
        adjustment = {
          error: new Error("No se pudo registrar el stock inicial."),
        };
      }

      if (adjustment.error) {
        console.error(
          "Error registrando stock inicial del insumo:",
          adjustment.error,
        );
        try {
          const { error: rollbackError } = await supabase.rpc(
            "delete_inventory_item_cascade",
            { p_item_id: data.id },
          );
          if (rollbackError) throw rollbackError;
        } catch (rollbackError) {
          console.error(
            "No se pudo revertir el insumo sin stock inicial:",
            rollbackError,
          );
          setQuickInventoryError(
            "El insumo se creó con stock 0, pero no se pudo registrar ni revertir el stock inicial. Revisa el inventario.",
          );
          setSavingQuickInventory(false);
          return;
        }
        setQuickInventoryError(
          "No se pudo registrar el stock inicial; el insumo no se creó. Intenta nuevamente.",
        );
        setSavingQuickInventory(false);
        return;
      }
      const adjustmentData = Array.isArray(adjustment.data)
        ? adjustment.data[0]
        : adjustment.data;
      savedStock = Number(adjustmentData?.stock ?? initialStock);
    }

    const categoryName =
      inventoryCategories.find(
        (category) => category.id === data.category_id,
      )?.name || "Sin categoría";
    const nextIngredients = [...availableIngredients, {
      ...data,
      stock: savedStock,
      categoryName,
    }].sort((a, b) => a.name.localeCompare(b.name));
    setAvailableIngredients(nextIngredients);
    setExpandedIngredientCategories((current) =>
      new Set(current).add(data.category_id),
    );
    setSelectedIngredients((current) => [
      ...current,
      { inventoryItemId: data.id, quantity: 1 },
    ]);
    const cachedCatalog = readCatalogCache(businessId);
    if (cachedCatalog) {
      writeCatalogCache(businessId, {
        ...cachedCatalog,
        ingredients: nextIngredients,
        inventoryCategories,
      });
    }
    setQuickInventoryItem({
      name: "",
      categoryId: data.category_id,
      unit,
      stock: "",
    });
    setQuickInventoryError("");
    setQuickInventoryForm(null);
    setQuickInventoryCategoryLocked(false);
    setSavingQuickInventory(false);
  };

  const selectedUnit = units.find((unit) => unit.id === formData.unitId);
  const editingProduct = products.find((product) => product.id === editingId);
  const stockStep = selectedUnit?.allows_fraction ? 0.1 : 1;
  const getProductFormSnapshot = (data, groups, ingredients) =>
    JSON.stringify({
      product: {
        name: formatProductNameForStorage(data.name),
        categoryId: data.categoryId || "",
        price: Number(data.price) || 0,
        description: formatStoredText(data.description),
        stock: Number(data.stock) || 0,
        minStock: Number(data.minStock) || 0,
        unitId: data.unitId || "",
        image: data.image || "",
      },
      optionGroups: groups.map((group, index) => ({
        name: formatStoredText(group.name),
        description: formatStoredText(group.description),
        is_required: Boolean(group.is_required),
        selection_type: group.selection_type || "single",
        min_selections: Number(group.min_selections) || 0,
        max_selections: group.max_selections || null,
        price_mode: group.price_mode || "sum",
        max_extra_price:
          group.max_extra_price === "" || group.max_extra_price == null
            ? null
            : Number(group.max_extra_price),
        order_index: index + 1,
        items: group.items.map((item, itemIndex) => ({
          nombre: formatStoredText(item.nombre),
          precio_extra: Number(item.precio_extra) || 0,
          order_index: itemIndex + 1,
          childGroups: getOptionGroupSnapshot(item.childGroups || []),
        })),
      })),
      selectedIngredients: [...ingredients]
        .map((ingredient) => ({
          inventoryItemId: ingredient.inventoryItemId,
          quantity: Number(ingredient.quantity),
        }))
        .sort((a, b) =>
          a.inventoryItemId.localeCompare(b.inventoryItemId),
        ),
    });
  const getOptionGroupSnapshot = (groups) =>
    groups.map((group, index) => ({
      name: formatStoredText(group.name),
      description: formatStoredText(group.description),
      is_required: Boolean(group.is_required),
      selection_type: group.selection_type || "single",
      min_selections: Number(group.min_selections) || 0,
      max_selections: group.max_selections || null,
      price_mode: group.price_mode || "sum",
      max_extra_price:
        group.max_extra_price === "" || group.max_extra_price == null
          ? null
          : Number(group.max_extra_price),
      order_index: index + 1,
      items: group.items.map((item, itemIndex) => ({
        nombre: formatStoredText(item.nombre),
        precio_extra: Number(item.precio_extra) || 0,
        order_index: itemIndex + 1,
        childGroups: getOptionGroupSnapshot(item.childGroups || []),
      })),
    }));
  const hasProductFormChanges =
    initialProductFormSnapshot !== null &&
    getProductFormSnapshot(formData, optionGroups, selectedIngredients) !==
      initialProductFormSnapshot;

  // ========== FUNCIONES PARA PRODUCTOS ==========

  // Filtrar y buscar
  const filteredProducts = useMemo(() => {
    let result = [...products];

    // Búsqueda
    if (searchQuery) {
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          p.category.toLowerCase().includes(searchQuery.toLowerCase()) ||
          p.id.toString().includes(searchQuery),
      );
    }

    // Filtro por categoría
    if (filterCategory !== "todos") {
      result = result.filter((p) => p.category === filterCategory);
    }

    // Filtro por disponibilidad
    if (filterStatus === "activos") {
      result = result.filter((p) => p.isActive && !isProductSoldOut(p, inventoryEnabled));
    } else if (filterStatus === "agotados") {
      result = result.filter(
        (p) => p.isActive && isProductSoldOut(p, inventoryEnabled),
      );
    } else if (filterStatus === "archivados") {
      result = result.filter((p) => !p.isActive);
    } else if (inventoryEnabled && filterStatus === "bajo_stock") {
      result = result.filter(
        (p) =>
          p.isActive &&
          !isProductSoldOut(p, inventoryEnabled) &&
          isProductLowStock(p),
      );
    }

    // Ordenar
    const categoryOrder = new Map(
      categoryRecords.map((category) => [
        category.id,
        Number(category.order_index ?? 0),
      ]),
    );
    result.sort((a, b) => {
      if (sortBy === "order") {
        const categoryOrderDifference =
          (categoryOrder.get(a.categoryId) ?? Number.MAX_SAFE_INTEGER) -
          (categoryOrder.get(b.categoryId) ?? Number.MAX_SAFE_INTEGER);
        return (
          categoryOrderDifference ||
          a.orderIndex - b.orderIndex ||
          a.name.localeCompare(b.name)
        );
      }
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "price-asc") return a.price - b.price;
      if (sortBy === "price-desc") return b.price - a.price;
      return 0;
    });

    return result;
  }, [
    products,
    categoryRecords,
    searchQuery,
    filterCategory,
    filterStatus,
    sortBy,
    inventoryEnabled,
  ]);

  const visibleProducts = filteredProducts.slice(0, visibleProductCount);

  useEffect(() => {
    setVisibleProductCount(PRODUCT_RENDER_BATCH_SIZE);
  }, [searchQuery, filterCategory, filterStatus, sortBy]);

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
      { rootMargin: "400px" },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filteredProducts.length, visibleProductCount]);

  const selectedProductRecords = products.filter((product) =>
    selectedProducts.has(product.id),
  );
  const canActivateSelected = selectedProductRecords.some(
    (product) => product.isActive && isProductSoldOut(product, inventoryEnabled),
  );
  const canExhaustSelected = selectedProductRecords.some(
    (product) => product.isActive && !isProductSoldOut(product, inventoryEnabled),
  );
  const canArchiveSelected = selectedProductRecords.some(
    (product) => product.isActive,
  );
  const canUnarchiveSelected = selectedProductRecords.some(
    (product) => !product.isActive,
  );

  const selectProductCategory = (category) => {
    setFormData((current) => ({
      ...current,
      categoryId: category.id,
      category: category.name,
    }));
    setCategorySearch(category.name);
    setIsCategoryDropdownOpen(false);
  };

  // Abrir modal para crear nuevo
  const handleNewProduct = () => {
    setEditingId(null);
    setCategorySearch("");
    setIsCategoryDropdownOpen(false);
    setImageEditor(null);
    setImageEditorError("");
    setQuickInventoryForm(null);
    setQuickInventoryCategoryLocked(false);
    setQuickInventoryError("");
    setQuickCategoryOpen(false);
    setQuickCategoryName("");
    const newFormData = {
      name: "",
      categoryId: "",
      category: "",
      price: "",
      description: "",
      stock: 0,
      minStock: 0,
      unitId:
        units.find((unit) => unit.name === "UNIDAD")?.id || units[0]?.id || "",
      image: "",
    };
    setFormData(newFormData);
    setOptionGroups([]);
    setSelectedIngredients([]);
    setOptionsLoading(false);
    setInitialProductFormSnapshot(getProductFormSnapshot(newFormData, [], []));
    setProductType("simple");
    setIsModalOpen(true);
  };

  const loadProductOptions = async (productId) => {
    setOptionsLoading(true);
    const [groupsResponse, itemsResponse] = await Promise.all([
      supabase
        .from("product_option_groups")
        .select("*")
        .eq("product_id", productId)
        .order("order_index", { ascending: true }),
      supabase
        .from("products_items")
        .select("*")
        .eq("product_id", productId)
        .order("order_index", { ascending: true }),
    ]);

    if (groupsResponse.error || itemsResponse.error) {
      console.error("Error cargando opciones del producto:", {
        groupsError: groupsResponse.error,
        itemsError: itemsResponse.error,
      });
      setOptionGroups([]);
      setOptionsLoading(false);
      return null;
    } else {
      const loadedGroups = buildProductOptionGroups(
        groupsResponse.data || [],
        itemsResponse.data || [],
      ).map((group) => ({
        id: group.id,
        name: formatSentenceInput(group.name || ""),
        description: formatSentenceInput(group.description || ""),
        is_required: Boolean(group.is_required),
        selection_type: group.selectionType || "single",
        min_selections: group.minSelections ?? 0,
        max_selections: group.maxSelections ?? null,
        price_mode: group.priceMode || "sum",
        max_extra_price: group.maxExtraPrice ?? "",
        order_index: Number(group.order || 0),
        items: (group.opciones || []).map((item) => ({
          id: item.id,
          nombre: formatSentenceInput(item.nombre || ""),
          precio_extra: Number(item.precio_extra || 0),
          order_index: Number(item.order || 0),
          childGroups: (item.grupos || []).map((childGroup) =>
            mapLoadedOptionGroup(childGroup),
          ),
        })),
      }));
      setOptionGroups(loadedGroups);
      setExpandedOptionGroups(new Set());
      setOptionsLoading(false);
      return loadedGroups;
    }
  };

  // Abrir modal para editar
  const handleEditProduct = (product) => {
    setEditingId(product.id);
    setCategorySearch(product.category || "");
    setIsCategoryDropdownOpen(false);
    setImageEditor(null);
    setImageEditorError("");
    setQuickInventoryForm(null);
    setQuickInventoryCategoryLocked(false);
    setQuickInventoryError("");
    setQuickCategoryOpen(false);
    setQuickCategoryName("");
    const editFormData = {
      name: formatProductName(product.name),
      categoryId: product.categoryId,
      category: product.category,
      price: product.price,
      description: formatSentenceInput(product.description),
      stock: product.stock,
      minStock: product.minStock,
      unitId:
        product.unit_id ||
        units.find((unit) => unit.name === "UNIDAD")?.id ||
        units[0]?.id ||
        "",
      image: product.image,
    };
    setFormData(editFormData);
    setOptionGroups([]);
    setProductType("configurable");
    setSelectedIngredients([]);
    setExpandedOptionGroups(new Set());
    setInitialProductFormSnapshot(null);
    Promise.all([
      loadProductIngredients(product.id),
      loadProductOptions(product.id),
    ]).then(([loadedIngredients, loadedGroups]) => {
      if (!loadedIngredients || !loadedGroups) {
        alert(
          "No se pudieron cargar los datos actuales del producto. No podrás guardarlo hasta volver a abrirlo.",
        );
        return;
      }
      setInitialProductFormSnapshot(
        getProductFormSnapshot(editFormData, loadedGroups, loadedIngredients),
      );
      setProductType(loadedGroups.length > 0 ? "configurable" : "simple");
    });
    setIsModalOpen(true);
  };

  const closeProductModal = () => {
    setIsModalOpen(false);
    setCategorySearch("");
    setIsCategoryDropdownOpen(false);
    setProductType(null);
    focusStockOnOpen.current = false;
    setEditingId(null);
    setInitialProductFormSnapshot(null);
    setImageEditor(null);
    setImageEditorError("");
    setQuickInventoryForm(null);
    setQuickInventoryCategoryLocked(false);
    setQuickInventoryError("");
    setQuickCategoryOpen(false);
    setQuickCategoryName("");
    navigate(location.pathname, { replace: true, state: null });
  };

  useEffect(() => {
    const productId = location.state?.productId;
    if (!productId || loadingProducts) return;
    const product = products.find((item) => item.id === productId);
    if (!product) return;
    focusStockOnOpen.current = Boolean(location.state?.focusStock);
    handleEditProduct(product);
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state, loadingProducts, products, navigate, location.pathname]);

  useEffect(() => {
    if (!isModalOpen || !editingId || !focusStockOnOpen.current) return;
    const stockInput = stockInputRef.current;
    focusStockOnOpen.current = false;
    if (!stockInput) return;
    stockInput.scrollIntoView({ behavior: "smooth", block: "center" });
    stockInput.focus();
    stockInput.select();
  }, [editingId, inventoryEnabled, isModalOpen]);

  const createOptionId = () =>
    `option-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const loadProductIngredients = async (productId) => {
    const { data, error } = await supabase
      .from("product_ingredients")
      .select("inventory_item_id, quantity")
      .eq("product_id", productId);

    if (error) {
      console.error("Error cargando insumos del producto:", error);
      setSelectedIngredients([]);
      return null;
    }

    const loadedIngredients = (data || []).map((ingredient) => ({
      inventoryItemId: ingredient.inventory_item_id,
      quantity: Number(ingredient.quantity || 1),
    }));
    setSelectedIngredients(loadedIngredients);
    return loadedIngredients;
  };

  const toggleProductIngredient = (inventoryItemId) => {
    setSelectedIngredients((current) => {
      const exists = current.some(
        (ingredient) => ingredient.inventoryItemId === inventoryItemId,
      );
      return exists
        ? current.filter(
            (ingredient) => ingredient.inventoryItemId !== inventoryItemId,
          )
        : [...current, { inventoryItemId, quantity: 1 }];
    });
  };

  const updateProductIngredientQuantity = (inventoryItemId, quantity) => {
    setSelectedIngredients((current) =>
      current.map((ingredient) =>
        ingredient.inventoryItemId === inventoryItemId
          ? {
              ...ingredient,
              quantity: Math.max(0.001, Number(quantity) || 0.001),
            }
          : ingredient,
      ),
    );
  };

  const saveProductIngredients = async (productId) => {
    const { error: deleteError } = await supabase
      .from("product_ingredients")
      .delete()
      .eq("product_id", productId);
    if (deleteError) throw deleteError;

    if (selectedIngredients.length === 0) return;

    const { error: insertError } = await supabase
      .from("product_ingredients")
      .insert(
        selectedIngredients.map((ingredient) => ({
          product_id: productId,
          inventory_item_id: ingredient.inventoryItemId,
          quantity: ingredient.quantity,
        })),
      );
    if (insertError) throw insertError;
  };

  const addOptionGroup = (parentItemId = null) => {
    const newGroup = createOptionGroup();
    if (!parentItemId) {
      setOptionGroups((groups) => [
        ...groups,
        { ...newGroup, order_index: groups.length + 1 },
      ]);
    } else {
      const addToItem = (groups) =>
        groups.map((group) => ({
          ...group,
          items: group.items.map((item) =>
            item.id === parentItemId
              ? {
                  ...item,
                  childGroups: [
                    ...(item.childGroups || []),
                    {
                      ...newGroup,
                      order_index: (item.childGroups || []).length + 1,
                    },
                  ],
                }
              : {
                  ...item,
                  childGroups: addToItem(item.childGroups || []),
                },
          ),
        }));
      setOptionGroups(addToItem);
    }
    setExpandedOptionGroups((groups) => new Set([...groups, newGroup.id]));
  };

  const createOptionGroup = () => ({
      id: createOptionId(),
      name: "",
      description: "",
      is_required: false,
      selection_type: "single",
      min_selections: 0,
      max_selections: null,
      price_mode: "sum",
      max_extra_price: "",
      order_index: 0,
      items: [],
    });

  const toggleOptionGroup = (groupId) => {
    setExpandedOptionGroups((groups) => {
      const nextGroups = new Set(groups);
      if (nextGroups.has(groupId)) nextGroups.delete(groupId);
      else nextGroups.add(groupId);
      return nextGroups;
    });
  };

  const updateOptionGroup = (groupId, changes) => {
    const updateTree = (groups) =>
      groups.map((group) =>
        group.id === groupId
          ? { ...group, ...changes }
          : {
              ...group,
              items: group.items.map((item) => ({
                ...item,
                childGroups: updateTree(item.childGroups || []),
              })),
            },
      );
    setOptionGroups(updateTree);
  };

  const updateRequiredOptionGroup = (group) => {
    updateOptionGroup(group.id, {
      is_required: !group.is_required,
      min_selections: !group.is_required
        ? Math.max(1, Number(group.min_selections) || 0)
        : 0,
    });
  };

  const removeOptionGroup = (groupId) => {
    const removeFromTree = (groups) =>
      groups
        .filter((group) => group.id !== groupId)
        .map((group, index) => ({
          ...group,
          order_index: index + 1,
          items: group.items.map((item) => ({
            ...item,
            childGroups: removeFromTree(item.childGroups || []),
          })),
        }));
    setOptionGroups(removeFromTree);
  };

  const confirmRemoveOptionGroup = (groupId, groupName) => {
    const confirmed = window.confirm(
      `¿Seguro que deseas quitar el grupo "${groupName || "sin nombre"}"?`,
    );
    if (confirmed) removeOptionGroup(groupId);
  };

  const addOptionItem = (groupId) => {
    const addToTree = (groups) =>
      groups.map((group) =>
        group.id === groupId
          ? {
              ...group,
              items: [
                ...group.items,
                {
                  id: createOptionId(),
                  nombre: "",
                  precio_extra: 0,
                  order_index: group.items.length + 1,
                  childGroups: [],
                },
              ],
            }
          : {
              ...group,
              items: group.items.map((item) => ({
                ...item,
                childGroups: addToTree(item.childGroups || []),
              })),
            },
      );
    setOptionGroups(addToTree);
  };

  const updateOptionItem = (groupId, itemId, changes) => {
    const updateInTree = (groups) =>
      groups.map((group) => ({
        ...group,
        items: group.items.map((item) =>
          group.id === groupId && item.id === itemId
            ? { ...item, ...changes }
            : {
                ...item,
                childGroups: updateInTree(item.childGroups || []),
              },
        ),
      }));
    setOptionGroups(updateInTree);
  };

  const removeOptionItem = (groupId, itemId) => {
    const removeFromTree = (groups) =>
      groups.map((group) => ({
        ...group,
        items:
          group.id === groupId
            ? group.items
                .filter((item) => item.id !== itemId)
                .map((item, index) => ({ ...item, order_index: index + 1 }))
            : group.items.map((item) => ({
                ...item,
                childGroups: removeFromTree(item.childGroups || []),
              })),
      }));
    setOptionGroups(removeFromTree);
  };

  const renderDependentGroupEditor = (group, depth = 1) => (
    <div
      key={group.id}
      className="space-y-3 rounded-xl border border-violet-400/15 bg-violet-400/[0.03] p-3"
      style={{ marginLeft: `${Math.min(depth, 3) * 12}px` }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-violet-200">
          Grupo dependiente{group.name ? ` · ${group.name}` : ""}
        </p>
        <button
          type="button"
          onClick={() => confirmRemoveOptionGroup(group.id, group.name)}
          className="rounded-lg p-2 text-neutral-500 hover:bg-red-500/10 hover:text-red-300"
          aria-label={`Eliminar grupo ${group.name || "dependiente"}`}
        >
          <Trash2 size={13} />
        </button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-[9px] text-neutral-500">
          <OptionFieldLabel
            title="Nombre del grupo"
            description="Identifica qué debe elegir el cliente en esta opción dependiente."
            example="Sabores para una pizza pequeña."
          >
            Nombre del grupo
          </OptionFieldLabel>
          <input
            value={group.name}
            onChange={(event) =>
              updateOptionGroup(group.id, {
                name: formatSentenceInput(event.target.value),
              })
            }
            placeholder="Ej: Elige el sabor"
            aria-label="Nombre del grupo dependiente"
            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
          />
        </label>
        <label className="space-y-1 text-[9px] text-neutral-500">
          <OptionFieldLabel
            title="Descripción"
            description="Instrucción breve que verá el cliente al personalizar el producto."
            example="Elige hasta dos sabores."
          >
            Descripción
          </OptionFieldLabel>
          <input
            value={group.description}
            onChange={(event) =>
              updateOptionGroup(group.id, {
                description: formatSentenceInput(event.target.value),
              })
            }
            placeholder="Descripción (opcional)"
            aria-label="Descripción del grupo dependiente"
            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
          />
        </label>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex items-center gap-2 text-[10px] text-neutral-300">
          <span className="flex items-center gap-2">
            <span className="flex items-center gap-1">
              Obligatorio
              <FieldHelp
                title="Grupo obligatorio"
                description="Si lo activas, el cliente tendrá que elegir al menos una opción antes de agregar el producto."
                example="Debe elegir un sabor para continuar."
              />
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-label="Grupo obligatorio"
            aria-checked={group.is_required}
            onClick={() => updateRequiredOptionGroup(group)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              group.is_required ? "bg-violet-500" : "bg-neutral-700"
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-4 w-4 rounded-full bg-white shadow-md transition-transform ${
                group.is_required ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>
        <label className="space-y-1 text-[9px] text-neutral-500">
          <OptionFieldLabel
            title="Tipo de selección"
            description="Define si el cliente puede elegir una sola opción o combinar varias."
            example="Una opción para un tamaño; varias para sabores mitad y mitad."
          >
            Selección
          </OptionFieldLabel>
          <select
            value={group.selection_type}
            onChange={(event) =>
              updateOptionGroup(group.id, {
                selection_type: event.target.value,
                max_selections:
                  event.target.value === "multiple"
                    ? group.max_selections
                    : null,
                min_selections:
                  event.target.value === "multiple"
                    ? group.min_selections
                    : Math.min(1, Number(group.min_selections) || 0),
              })
            }
            aria-label="Tipo de selección del grupo dependiente"
            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
          >
            <option value="single">Elegir una opción</option>
            <option value="multiple">Elegir varias opciones</option>
          </select>
        </label>
      </div>
      {group.selection_type === "multiple" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-[9px] text-neutral-500">
            <OptionFieldLabel
              title="Mínimo de opciones"
              description="Cantidad mínima de opciones que el cliente debe seleccionar."
              example="2 para exigir dos sabores."
            >
              Mínimo de opciones
            </OptionFieldLabel>
            <input
              type="number"
              min="0"
              step="1"
              value={group.min_selections ?? 0}
              onChange={(event) => {
                const minimum = Math.max(0, Math.floor(Number(event.target.value) || 0));
                updateOptionGroup(group.id, {
                  min_selections: minimum,
                  is_required: minimum > 0,
                });
              }}
              className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
            />
          </label>
          <label className="space-y-1 text-[9px] text-neutral-500">
            <OptionFieldLabel
              title="Máximo de opciones"
              description="Límite de opciones que el cliente puede elegir. Déjalo vacío para no limitar."
              example="2 para permitir como máximo dos sabores."
            >
              Máximo de opciones (vacío = sin límite)
            </OptionFieldLabel>
            <input
              type="number"
              min={Math.max(1, Number(group.min_selections) || 1)}
              step="1"
              value={group.max_selections ?? ""}
              onChange={(event) => {
                const maximum = event.target.value
                  ? Math.max(1, Math.floor(Number(event.target.value)))
                  : null;
                updateOptionGroup(group.id, {
                  max_selections: maximum,
                  min_selections:
                    maximum === null
                      ? group.min_selections
                      : Math.min(Number(group.min_selections) || 0, maximum),
                });
              }}
              className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
            />
          </label>
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-[9px] text-neutral-500">
          <OptionFieldLabel
            title="Cómo calcular el precio"
            description="Decide cómo se cobran las opciones seleccionadas."
            example="En mitad y mitad, cobra solo el sabor más costoso."
          >
            Cómo calcular el precio
          </OptionFieldLabel>
          <select
            value={group.price_mode || "sum"}
            onChange={(event) =>
              updateOptionGroup(group.id, { price_mode: event.target.value })
            }
            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
          >
            <option value="sum">Sumar los precios elegidos</option>
            <option value="highest">Cobrar solo el precio más alto</option>
          </select>
        </label>
        <label className="space-y-1 text-[9px] text-neutral-500">
          <OptionFieldLabel
            title="Tope de precio"
            description="Máximo que se cobrará por los extras de este grupo cuando el cálculo esté en modo suma. No aplica al cobrar el más caro."
            example="Si suman $8.000 y el tope es $6.000, se cobran $6.000."
          >
            Tope de precio (solo al sumar extras)
          </OptionFieldLabel>
          <input
            type="number"
            min="0"
            step="1"
            value={group.max_extra_price ?? ""}
            disabled={group.price_mode === "highest"}
            onChange={(event) =>
              updateOptionGroup(group.id, {
                max_extra_price: event.target.value,
              })
            }
            placeholder={
              group.price_mode === "highest"
                ? "No aplica"
                : "Sin tope"
            }
            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </label>
      </div>
      <div className="space-y-2 border-t border-white/5 pt-3">
        {(group.items || []).map((item, index) => (
          <div key={item.id} className="space-y-2 rounded-lg bg-black/20 p-2">
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_150px_32px]">
              <label className="space-y-1 text-[9px] text-neutral-500">
                <OptionFieldLabel
                  title="Nombre de la opción"
                  description="Nombre concreto que aparecerá como alternativa para el cliente."
                  example="Pepperoni."
                >
                  Nombre de la opción
                </OptionFieldLabel>
                <input
                  value={item.nombre}
                  onChange={(event) =>
                    updateOptionItem(group.id, item.id, {
                      nombre: formatSentenceInput(event.target.value),
                    })
                  }
                  placeholder={`Opción ${index + 1}`}
                  aria-label="Nombre de opción dependiente"
                  className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
                />
              </label>
              <label className="space-y-1 text-[9px] text-neutral-500">
                <OptionFieldLabel
                  title="Precio adicional"
                  description="Monto que se suma al precio del producto si el cliente elige esta opción."
                  example="$2.000 adicionales por elegir pollo."
                >
                  Precio adicional
                </OptionFieldLabel>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={item.precio_extra ?? 0}
                  onChange={(event) =>
                    updateOptionItem(group.id, item.id, {
                      precio_extra: event.target.value,
                    })
                  }
                  aria-label="Precio extra de opción dependiente"
                  className="h-9 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 text-[11px] text-white outline-none focus:border-violet-400/50"
                />
              </label>
              <button
                type="button"
                onClick={() => removeOptionItem(group.id, item.id)}
                aria-label={`Eliminar opción ${item.nombre || index + 1}`}
                className="justify-self-end rounded-lg p-2 text-neutral-500 hover:bg-red-500/10 hover:text-red-300"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={() => addOptionItem(group.id)}
          className="text-[9px] font-bold text-violet-300 hover:text-violet-200"
        >
          + Agregar opción
        </button>
      </div>
    </div>
  );

  const saveProductOptions = async (productId) => {
    const groupsPayload = optionGroups.map((group, groupIndex) => ({
      name: formatStoredText(group.name),
      description: formatStoredText(group.description),
      is_required: Boolean(group.is_required),
      selection_type: group.selection_type || "single",
      min_selections: Number(group.min_selections) || 0,
      max_selections:
        group.selection_type === "multiple"
          ? Number(group.max_selections) || null
          : null,
      price_mode: group.price_mode || "sum",
      max_extra_price:
        group.max_extra_price === "" || group.max_extra_price == null
          ? null
          : Number(group.max_extra_price) || 0,
      order_index: groupIndex + 1,
      items: (group.items || []).map((item, itemIndex) => ({
        nombre: formatStoredText(item.nombre),
        precio_extra: Number(item.precio_extra) || 0,
        order_index: itemIndex + 1,
        childGroups: item.childGroups || [],
      })),
    }));

    const { error } = await supabase.rpc("replace_product_options", {
      p_product_id: productId,
      p_groups: groupsPayload,
    });
    if (error) throw error;
  };

  const openProductImageEditor = (file) => {
    if (!file) return;

    if (
      !file.type.startsWith("image/") ||
      file.size > 5 * 1024 * 1024
    ) {
      alert("Selecciona una imagen de máximo 5 MB.");
      return;
    }

    setImageEditorError("");
    setImageEditor({
      file,
      type: "product",
      url: URL.createObjectURL(file),
    });
  };

  const handleProductImageFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    openProductImageEditor(file);
  };

  const handleProductImageDrop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setIsProductImageDragging(false);
    openProductImageEditor(event.dataTransfer.files?.[0]);
  };

  const handleCardImageDragEnter = (event, product) => {
    if (product.image) return;
    event.preventDefault();
    event.stopPropagation();
    setDraggingCardImageId(product.id);
  };

  const handleCardImageDrop = (event, product) => {
    if (product.image) return;
    event.preventDefault();
    event.stopPropagation();
    setDraggingCardImageId(null);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 5 * 1024 * 1024) {
      alert("Selecciona una imagen de máximo 5 MB.");
      return;
    }
    setDirectImageProductId(product.id);
    openProductImageEditor(file);
  };

  const applyProductImageCrop = async (crop) => {
    if (!imageEditor) return;

    try {
      const image = new window.Image();
      image.src = imageEditor.url;
      await image.decode();

      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 1024;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No se pudo preparar el recorte.");

      context.drawImage(
        image,
        crop.x * image.naturalWidth,
        crop.y * image.naturalHeight,
        crop.width * image.naturalWidth,
        crop.height * image.naturalHeight,
        0,
        0,
        canvas.width,
        canvas.height,
      );

      const blob = await compressCanvasToImage(canvas);
      const reader = new FileReader();
      const dataUrl = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = () =>
          reject(new Error("No se pudo preparar la imagen del producto."));
        reader.readAsDataURL(blob);
      });

      if (directImageProductId) {
        setSavingCardImage(true);
        const imageBlob = await fetch(dataUrl).then((response) =>
          response.blob(),
        );
        const extension = imageBlob.type === "image/png" ? "png" : "webp";
        const uploadedImagePath = `${businessId}/productos-imagenes/${crypto.randomUUID()}.${extension}`;
        const { error: uploadError } = await supabase.storage
          .from("business-assets")
          .upload(uploadedImagePath, imageBlob, {
            contentType: imageBlob.type,
            upsert: false,
          });
        if (uploadError) throw uploadError;

        const { data: publicUrlData } = supabase.storage
          .from("business-assets")
          .getPublicUrl(uploadedImagePath);
        const { error: updateError } = await supabase
          .from("products")
          .update({ image_url: publicUrlData.publicUrl })
          .eq("id", directImageProductId)
          .eq("business_id", businessId);
        if (updateError) throw updateError;

        setProducts((current) =>
          current.map((product) =>
            product.id === directImageProductId
              ? { ...product, image: publicUrlData.publicUrl }
              : product,
          ),
        );
        setSavingCardImage(false);
        setDirectImageProductId(null);
      } else {
      setFormData((current) => ({ ...current, image: dataUrl }));
      }
      setImageEditor(null);
      setImageEditorError("");
    } catch (error) {
      console.error("Error preparando la imagen del producto:", error);
      setImageEditorError(
        error.message || "No se pudo preparar la imagen del producto.",
      );
      setSavingCardImage(false);
    }
  };

  // Guardar producto
  const handleSaveProduct = async () => {
    if (!formData.name || !formData.price) {
      alert("Completa nombre y precio");
      return;
    }

    if (!formData.categoryId) {
      alert("Selecciona una categoría");
      return;
    }
    if (!formData.unitId) {
      alert("Selecciona una unidad de venta");
      return;
    }

    setSavingProduct(true);
    const previousProductImage = editingId
      ? products.find((product) => product.id === editingId)?.image_url ||
        products.find((product) => product.id === editingId)?.image ||
        null
      : null;
    let imageUrl = formData.image || null;
    let uploadedImagePath = null;

    if (imageUrl?.startsWith("data:image/")) {
      const imageBlob = await fetch(imageUrl).then((response) =>
        response.blob(),
      );
      if (!["image/webp", "image/png"].includes(imageBlob.type)) {
        alert("La imagen del producto no se convirtió a un formato compatible.");
        setSavingProduct(false);
        return;
      }
      const extension = imageBlob.type.split("/")[1];
      uploadedImagePath = `${businessId}/productos-imagenes/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from("business-assets")
        .upload(uploadedImagePath, imageBlob, {
          contentType: imageBlob.type,
          upsert: false,
        });

      if (uploadError) {
        console.error("Error subiendo imagen del producto:", uploadError);
        alert("No se pudo subir la imagen del producto.");
        setSavingProduct(false);
        return;
      }

      const { data: publicUrlData } = supabase.storage
        .from("business-assets")
        .getPublicUrl(uploadedImagePath);
      imageUrl = publicUrlData.publicUrl;
    }

    const payload = {
      name: formatProductNameForStorage(formData.name),
      category_id: formData.categoryId,
      price: Number(formData.price),
      description: formatStoredText(formData.description),
      ...(inventoryEnabled
        ? {
            stock: Number(formData.stock) || 0,
            min_stock: Number(formData.minStock) || 0,
          }
        : {}),
      unit_id: formData.unitId || null,
      image_url: imageUrl,
    };
    let query;
    if (editingId) {
      query = supabase.from("products").update(payload).eq("id", editingId);
    } else {
      const { data: lastProduct, error: indexError } = await supabase
        .from("products")
        .select("order_index")
        .eq("business_id", businessId)
        .eq("category_id", formData.categoryId)
        .not("order_index", "is", null)
        .order("order_index", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (indexError) {
        console.error("Error obteniendo el último order_index:", indexError);
        alert("No se pudo calcular el orden del producto");
        setSavingProduct(false);
        return;
      }

      const nextOrderIndex = Number(lastProduct?.order_index || 0) + 1;
      query = supabase.from("products").insert({
        ...payload,
        business_id: businessId,
        order_index: nextOrderIndex,
        is_active: true,
        ...(inventoryEnabled ? { is_sold_out: false } : {}),
      });
    }
    const { data, error } = await query.select().single();

    if (error) {
      console.error("Error guardando producto:", error);
      let uploadedImageCleanupFailed = false;
      if (uploadedImagePath) {
        try {
          await removeStorageObjectIfUnused(
            "business-assets",
            uploadedImagePath,
          );
        } catch (cleanupError) {
          uploadedImageCleanupFailed = true;
          console.error(
            "No se pudo borrar la imagen que no quedó asociada al producto:",
            cleanupError,
          );
        }
      }
      alert(
        uploadedImageCleanupFailed
          ? "No se pudo guardar el producto ni limpiar su imagen temporal de Supabase."
          : "No se pudo guardar el producto.",
      );
    } else {
      if (previousProductImage && previousProductImage !== imageUrl) {
        try {
          await removeStorageObjectIfUnused(
            "business-assets",
            previousProductImage,
          );
        } catch (cleanupError) {
          console.error("No se pudo limpiar la imagen anterior:", cleanupError);
          alert(
            "El producto se guardó, pero no se pudo borrar su imagen anterior de Supabase.",
          );
        }
      }

      try {
        await saveProductOptions(data.id);
        if (inventoryEnabled) {
          await saveProductIngredients(data.id);
        }
      } catch (optionsError) {
        console.error("Error guardando relaciones del producto:", optionsError);
        alert(
          "El producto se guardó, pero no se pudieron guardar sus opciones o insumos.",
        );
        setSavingProduct(false);
        return;
      }
      const categoryMap = Object.fromEntries(
        categoryRecords.map((category) => [category.id, category.name]),
      );
      const mappedProduct = mapProduct(data, categoryMap);
      setProducts((current) =>
        editingId
          ? current.map((product) =>
              product.id === editingId ? mappedProduct : product,
            )
          : [...current, mappedProduct],
      );
      setIsModalOpen(false);
    }

    setSavingProduct(false);
  };

  const handleDownloadProductTemplate = async () => {
    setIsDownloadingProductTemplate(true);
    try {
      const productIds = products.map((product) => product.id);
      let rawGroups = [];
      let rawItems = [];
      if (productIds.length) {
        const fetchRelatedRows = async (table, ids) => {
          const rows = [];
          for (let offset = 0; offset < ids.length; offset += 100) {
            const idChunk = ids.slice(offset, offset + 100);
            let pageOffset = 0;
            while (true) {
              const { data, error } = await supabase
                .from(table)
                .select("*")
                .in("product_id", idChunk)
                .order("product_id", { ascending: true })
                .order("order_index", { ascending: true })
                .order("id", { ascending: true })
                .range(pageOffset, pageOffset + 999);
              if (error) throw error;
              rows.push(...(data || []));
              if ((data || []).length < 1000) break;
              pageOffset += 1000;
            }
          }
          return rows;
        };
        const [groupsResponse, itemsResponse] = await Promise.all([
          fetchRelatedRows("product_option_groups", productIds),
          fetchRelatedRows("products_items", productIds),
        ]);
        rawGroups = groupsResponse;
        rawItems = itemsResponse;
      }
      const categoryNames = Object.fromEntries(
        categoryRecords.map((category) => [category.id, category.name]),
      );
      const template = await downloadProductTemplate({
        categories: categoryRecords,
        units,
        products: products.map((product) => ({
          id: product.id,
          name: product.name,
          description: product.description || "",
          price: product.price,
          category: categoryNames[product.categoryId] || product.category || "",
          unit:
                units.find((unit) =>
                  product.unitId &&
                  String(unit.id) === String(product.unitId),
                )?.name ||
                units.find((unit) =>
                  product.unit_id &&
                  String(unit.id) === String(product.unit_id),
                )?.name ||
                product.unit ||
                "",
          stock: product.stock,
          minStock: product.minStock,
          isActive: product.isActive,
          imageUrl: product.image_url
            ? /^https?:\/\//i.test(product.image_url)
              ? product.image_url
              : supabase.storage
                  .from("business-assets")
                  .getPublicUrl(product.image_url).data.publicUrl
            : "",
          optionGroups: buildProductOptionGroups(
            rawGroups.filter((group) => group.product_id === product.id),
            rawItems.filter((item) => item.product_id === product.id),
          ).map(mapLoadedOptionGroup),
        })),
      });
      const url = URL.createObjectURL(template);
      const link = document.createElement("a");
      link.href = url;
      link.download = "catalogo-productos-gloto.xlsx";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error("No se pudo generar la plantilla de productos:", error);
      alert(
        `No se pudo descargar la plantilla de Excel. ${
          error?.message || "Intenta nuevamente."
        }`,
      );
    } finally {
      setIsDownloadingProductTemplate(false);
    }
  };

  const handleProductSpreadsheetFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setSpreadsheetCategoryEdit(null);
    setSpreadsheetResult({
      fileName: file.name,
      products: [],
      errors: [],
      similarProducts: [],
      parsing: true,
    });
    setSpreadsheetCategoryFilter("todas");
    setSpreadsheetSearchQuery("");
    setSimilarProductsConfirmed(false);
    try {
      const parsed = await parseProductWorkbook(file, {
        categories: categoryRecords,
        units,
      });
      const errors = [...parsed.errors];
      if (parsed.products.length === 0) {
        errors.push("No se encontraron productos para importar.");
      }
      const similarProducts = findSimilarProducts(parsed.products, products);
      setSpreadsheetResult({
        fileName: file.name,
        products: parsed.products,
        errors,
        similarProducts,
        parsing: false,
      });
    } catch (error) {
      console.error("No se pudo leer la plantilla de productos:", error);
      setSpreadsheetResult({
        fileName: file.name,
        products: [],
        errors: [
          error.message ||
            "No se pudo leer el archivo Excel. Descarga y usa la plantilla de Gloto.",
        ],
        similarProducts: [],
        parsing: false,
      });
    }
  };

  const handleOpenCatalogEditor = () => {
    if (!products.length) {
      alert("No hay productos para editar.");
      return;
    }

    const categoryById = new Map(
      categoryRecords.map((category) => [String(category.id), category]),
    );
    setSpreadsheetCategoryEdit(null);
    setSpreadsheetCategoryFilter("todas");
    setSpreadsheetSearchQuery("");
    setSimilarProductsConfirmed(false);
    setSpreadsheetResult({
      fileName: "Edición rápida del catálogo",
      source: "catalog",
      editedProductIds: new Set(),
      products: products.map((product) => {
        const category = categoryById.get(String(product.categoryId));
        const imageUrl = product.image_url
          ? /^https?:\/\//i.test(product.image_url)
            ? product.image_url
            : supabase.storage
                .from("business-assets")
                .getPublicUrl(product.image_url).data.publicUrl
          : "";
        return {
          id: product.id,
          name: product.name || "",
          originalName: product.name || "",
          description: product.description || "",
          price: product.price ?? 0,
          category,
          categoryName: category?.name || product.category || "",
          unit: units.find(
            (unit) => String(unit.id) === String(product.unitId),
          ) || { id: product.unitId || null },
          stock: product.stock ?? 0,
          minStock: product.minStock ?? 0,
          isActive: product.isActive,
          imageUrl,
          imageUrlOriginalValue: imageUrl,
          imageUrlStorageValue: product.image_url || "",
          preserveExistingImage: true,
          hasImageUrlColumn: true,
          optionGroups: [],
        };
      }),
      errors: [],
      similarProducts: [],
      parsing: false,
    });
  };

  const updateSpreadsheetProduct = (productIndex, field, value) => {
    if (field === "name") setSimilarProductsConfirmed(false);
    setSpreadsheetResult((current) => {
      if (!current) return current;
      const importedProduct = current.products[productIndex];
      const productsToSave = current.products.map((product, index) => {
        if (index !== productIndex) return product;
        if (field === "categoryName") {
          const category = categoryRecords.find(
            (record) =>
              String(record.name || "").trim().toLowerCase() ===
              String(value || "").trim().toLowerCase(),
          );
          return { ...product, categoryName: value, category: category || null };
        }
        return {
          ...product,
          [field]: value,
          ...(field === "imageUrl"
            ? {
                preserveExistingImage:
                  value === product.imageUrlOriginalValue,
                hasImageUrlColumn: true,
              }
            : {}),
        };
      });
      let errors = current.errors;
      if (importedProduct) {
        const rowNumber = productIndex + 2;
        const fieldError =
          field === "price"
            ? '"Precio"'
            : field === "categoryName"
              ? "la categoría es obligatoria"
              : field === "imageUrl"
                ? '"imagen_url"'
                : null;
        if (fieldError) {
          errors = errors.filter(
            (error) =>
              !error.includes(`fila ${rowNumber}:`) ||
              !error.includes(fieldError),
          );
        }
      }
      return {
        ...current,
        products: productsToSave,
        editedProductIds:
          current.source === "catalog"
            ? new Set([
                ...(current.editedProductIds || []),
                String(importedProduct?.id || ""),
              ])
            : current.editedProductIds,
        errors,
        similarProducts: findSimilarProducts(productsToSave, products),
      };
    });
  };

  const renameSpreadsheetCategory = (currentName, nextName) => {
    if (isImportingProducts || spreadsheetResult?.outcome) return;
    const categoryName = String(nextName || "").trim();
    if (!categoryName) {
      alert("El nombre de la categoría no puede quedar vacío.");
      return;
    }

    setSpreadsheetResult((current) => {
      if (!current) return current;
      const category = categoryRecords.find(
        (record) =>
          String(record.name || "").trim().toLowerCase() ===
          categoryName.toLowerCase(),
      );
      return {
        ...current,
        products: current.products.map((product) =>
          product.categoryName === currentName
            ? { ...product, categoryName, category: category || null }
            : product,
        ),
        editedProductIds:
          current.source === "catalog"
            ? new Set([
                ...(current.editedProductIds || []),
                ...current.products
                  .filter((product) => product.categoryName === currentName)
                  .map((product) => String(product.id)),
              ])
            : current.editedProductIds,
      };
    });
    if (spreadsheetCategoryFilter === currentName) {
      setSpreadsheetCategoryFilter(categoryName);
    }
    setSpreadsheetCategoryEdit(null);
  };

  const saveImportedOptionGroups = async (
    productId,
    groups,
    parentItemId = null,
  ) => {
    for (const [groupIndex, group] of groups.entries()) {
      const { data: savedGroup, error: groupError } = await supabase
        .from("product_option_groups")
        .insert({
          product_id: productId,
          parent_item_id: parentItemId,
          name: formatStoredText(group.name),
          description: formatStoredText(group.description) || null,
          is_required: Boolean(group.is_required),
          selection_type: group.selection_type,
          min_selections: Number(group.min_selections) || 0,
          max_selections:
            group.selection_type === "multiple"
              ? Number(group.max_selections) || null
              : null,
          price_mode: group.price_mode || "sum",
          max_extra_price:
            group.max_extra_price == null
              ? null
              : Number(group.max_extra_price),
          order_index: groupIndex + 1,
        })
        .select("id")
        .single();
      if (groupError) throw groupError;

      for (const [itemIndex, item] of group.items.entries()) {
        const { data: savedItem, error: itemError } = await supabase
          .from("products_items")
          .insert({
            product_id: productId,
            option_group_id: savedGroup.id,
            nombre: formatStoredText(item.nombre),
            precio_extra: Number(item.precio_extra) || 0,
            order_index: itemIndex + 1,
          })
          .select("id")
          .single();
        if (itemError) throw itemError;
        await saveImportedOptionGroups(
          productId,
          item.childGroups || [],
          savedItem.id,
        );
      }
    }
  };

  const handleImportProducts = async () => {
    const productsToImport =
      spreadsheetResult?.source === "catalog"
        ? spreadsheetResult.products.filter((product) =>
            spreadsheetResult.editedProductIds?.has(String(product.id)),
          )
        : spreadsheetResult?.products || [];
    if (!businessId || productsToImport.length === 0) return;
    setIsImportingProducts(true);
    let importedCount = 0;
    const importedProducts = [];
    const imageCleanupFailures = [];
    const categoryMap = Object.fromEntries(
      categoryRecords.map((category) => [category.id, category.name]),
    );
    const categoryOrder = new Map();
    products.forEach((product) => {
      categoryOrder.set(
        product.categoryId,
        Math.max(
          categoryOrder.get(product.categoryId) || 0,
          Number(product.orderIndex) || 0,
        ),
      );
    });

    try {
      let nextCategoryRecords = [...categoryRecords];
      const categoriesByNormalizedName = new Map(
        nextCategoryRecords.map((category) => [
          String(category.name || "").trim().toLowerCase(),
          category,
        ]),
      );
      let nextCategoryOrder = Math.max(
        -1,
        ...nextCategoryRecords.map((category) =>
          Number(category.order_index ?? 0),
        ),
      );

      for (const product of productsToImport) {
        const normalizedCategoryName = String(
          product.categoryName || product.category?.name || "",
        )
          .trim()
          .toLowerCase();
        if (!normalizedCategoryName) continue;

        let category = product.category;
        if (!category?.id) {
          category = categoriesByNormalizedName.get(normalizedCategoryName);
        }
        if (!category?.id) {
          const name = formatProductNameForStorage(
            product.categoryName || product.category?.name,
          );
          nextCategoryOrder += 1;
          const { data, error } = await supabase
            .from("categories_shop")
            .insert({
              business_id: businessId,
              name,
              order_index: nextCategoryOrder,
            })
            .select("id,business_id,name,order_index,created_at")
            .single();
          if (error) throw error;
          category = data;
          nextCategoryRecords = [...nextCategoryRecords, data];
          categoriesByNormalizedName.set(normalizedCategoryName, data);
        }
        product.category = category;
        categoryMap[category.id] = category.name;
      }

      if (nextCategoryRecords.length !== categoryRecords.length) {
        setCategoryRecords(nextCategoryRecords);
        setCategories(nextCategoryRecords.map((category) => category.name));
        const cachedCatalog = readCatalogCache(businessId);
        if (cachedCatalog) {
          writeCatalogCache(businessId, {
            ...cachedCatalog,
            categories: nextCategoryRecords.map((category) => category.name),
            categoryRecords: nextCategoryRecords,
          });
        }
      }

      for (const product of productsToImport) {
        const categoryId = product.category?.id;
        const orderIndex = (categoryOrder.get(categoryId) || 0) + 1;
        const payload = {
          business_id: businessId,
          name: formatProductNameForStorage(product.name),
          description: product.description || null,
          price: product.price,
          category_id: categoryId,
          unit_id: product.unit?.id || null,
          is_active: product.isActive,
          order_index: orderIndex,
          image_url: product.preserveExistingImage
            ? product.imageUrlStorageValue || null
            : product.imageUrl || null,
          ...(inventoryEnabled
            ? {
                stock: product.stock,
                min_stock: product.minStock,
                is_sold_out: false,
              }
            : {}),
        };
        const importedId = String(product.id || "").trim();
        const existingProduct =
          products.find((item) => String(item.id) === importedId) ||
          products.find(
            (item) =>
              normalizeProductMatchName(item.name) ===
              normalizeProductMatchName(product.name),
          );
        let savedProduct;
        let productError;
        if (existingProduct) {
          const updatePayload = { ...payload };
          if (!product.hasImageUrlColumn) delete updatePayload.image_url;
          const response = await supabase
            .from("products")
            .update(updatePayload)
            .eq("id", existingProduct.id)
            .eq("business_id", businessId)
            .select("*")
            .single();
          savedProduct = response.data;
          productError = response.error;
        } else {
          const response = await supabase
            .from("products")
            .insert(payload)
            .select("*")
            .single();
          savedProduct = response.data;
          productError = response.error;
        }
        if (productError) throw productError;

        try {
          if (existingProduct && spreadsheetResult.source !== "catalog") {
            const { error: itemsDeleteError } = await supabase
              .from("products_items")
              .delete()
              .eq("product_id", savedProduct.id);
            if (itemsDeleteError) throw itemsDeleteError;
            const { error: groupsDeleteError } = await supabase
              .from("product_option_groups")
              .delete()
              .eq("product_id", savedProduct.id);
            if (groupsDeleteError) throw groupsDeleteError;
          }
          if (spreadsheetResult.source !== "catalog") {
            await saveImportedOptionGroups(
              savedProduct.id,
              product.optionGroups,
            );
          }
        } catch (optionsError) {
          console.error(
            `No se pudieron guardar las opciones de "${product.name}":`,
            optionsError,
          );
          const cleanupErrors = [];
          for (const table of ["products_items", "product_option_groups"]) {
            const { error: cleanupError } = await supabase
              .from(table)
              .delete()
              .eq("product_id", savedProduct.id);
            if (cleanupError) cleanupErrors.push(cleanupError);
          }
          let productCleanupError = null;
          if (!existingProduct) {
            const response = await supabase
              .from("products")
              .delete()
              .eq("id", savedProduct.id)
              .eq("business_id", businessId);
            productCleanupError = response.error;
          }
          if (productCleanupError) cleanupErrors.push(productCleanupError);
          if (cleanupErrors.length) {
            console.error(
              "No se pudo revertir completamente el producto importado:",
              cleanupErrors,
            );
            throw new Error(
              `Falló la configuración de "${product.name}" y no se pudo revertir por completo. Revisa ese producto en el catálogo.`,
              { cause: optionsError },
            );
          }
          throw new Error(
            `No se pudieron guardar las opciones de "${product.name}". Se canceló ese producto.`,
            { cause: optionsError },
          );
        }

        if (
          existingProduct?.image_url &&
          existingProduct.image_url !== savedProduct.image_url &&
          product.hasImageUrlColumn
        ) {
          try {
            await removeStorageObjectIfUnused(
              "business-assets",
              existingProduct.image_url,
            );
          } catch (cleanupError) {
            console.error(
              `No se pudo limpiar la imagen anterior de "${product.name}":`,
              cleanupError,
            );
            imageCleanupFailures.push(product.name);
          }
        }

        importedCount += 1;
        categoryOrder.set(categoryId, orderIndex);
        importedProducts.push(mapProduct(savedProduct, categoryMap));
      }

      setProducts((current) => {
        const nextProducts = [...current];
        importedProducts.forEach((importedProduct) => {
          const index = nextProducts.findIndex(
            (product) => product.id === importedProduct.id,
          );
          if (index >= 0) nextProducts[index] = importedProduct;
          else nextProducts.push(importedProduct);
        });
        return nextProducts;
      });
      setSpreadsheetResult({
        fileName: spreadsheetResult.fileName,
        products: spreadsheetResult.products,
        errors: [],
        outcome: `Se importaron o actualizaron ${importedCount} productos correctamente.${imageCleanupFailures.length ? ` No se pudieron limpiar ${imageCleanupFailures.length} imágenes anteriores de Supabase.` : ""}`,
        outcomeStatus: "success",
      });
    } catch (error) {
      console.error("Se detuvo la importación masiva de productos:", error);
      if (importedProducts.length) {
        setProducts((current) => {
          const nextProducts = [...current];
          importedProducts.forEach((importedProduct) => {
            const index = nextProducts.findIndex(
              (product) => product.id === importedProduct.id,
            );
            if (index >= 0) nextProducts[index] = importedProduct;
            else nextProducts.push(importedProduct);
          });
          return nextProducts;
        });
      }
      setSpreadsheetResult((current) => ({
        ...current,
        outcome: `Se importaron ${importedCount} de ${productsToImport.length} productos. La importación se detuvo: ${error.message || "error al guardar en Supabase"}`,
        outcomeStatus: importedCount ? "partial" : "error",
      }));
    } finally {
      setIsImportingProducts(false);
    }
  };

  const handleDeleteProduct = async (id) => {
    const product = products.find((item) => item.id === id);
    const { error } = await supabase
      .from("products")
      .delete()
      .eq("id", id)
      .eq("business_id", businessId);
    if (error) {
      console.error("Error eliminando producto:", error);
      alert(
        error.code === "23503"
          ? "Este producto tiene pedidos asociados y no se puede eliminar. Archívalo para conservar el historial."
          : "No se pudo eliminar el producto.",
      );
      return;
    }

    setProducts((current) => current.filter((item) => item.id !== id));
    setSelectedProducts((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    setDeleteConfirm(null);

    if (product?.image_url) {
      try {
        await removeStorageObjectIfUnused("business-assets", product.image_url);
      } catch (cleanupError) {
        console.error("No se pudo limpiar la imagen del producto:", cleanupError);
        alert(
          "El producto se eliminó, pero no se pudo borrar su imagen de Supabase Storage.",
        );
      }
    }
  };

  // Eliminar imagen
  const handleDeleteImage = (e) => {
    e.stopPropagation();
    setFormData({ ...formData, image: "" });
  };

  // Toggle disponibilidad
  const handleToggleSoldOut = async (id) => {
    const product = products.find((item) => item.id === id);
    if (!product) return;
    const nextIsSoldOut = !product.isSoldOut;
    const { error } = await supabase
      .from("products")
      .update({ is_sold_out: nextIsSoldOut })
      .eq("id", id);
    if (error) {
      console.error("Error actualizando disponibilidad:", error);
      return;
    }
    setProducts((current) =>
      current.map((item) =>
        item.id === id ? { ...item, isSoldOut: nextIsSoldOut } : item,
      ),
    );
  };

  const handleAdjustStock = async (id, adjustment) => {
    const product = products.find((item) => item.id === id);
    if (!product || !businessId || updatingStockIds.has(id)) return;

    const nextStock = Math.max(0, Number(product.stock || 0) + adjustment);
    if (nextStock === Number(product.stock || 0)) return;

    setUpdatingStockIds((current) => new Set(current).add(id));

    try {
      const { data, error } = await supabase
        .from("products")
        .update({ stock: nextStock })
        .eq("id", id)
        .eq("business_id", businessId)
        .select("id, stock")
        .single();

      if (error) throw error;

      const savedStock = Number(data.stock || 0);
      setProducts((current) =>
        current.map((item) =>
          item.id === id ? { ...item, stock: savedStock } : item,
        ),
      );

      const cachedCatalog = readCatalogCache(businessId);
      if (Array.isArray(cachedCatalog?.products)) {
        writeCatalogCache(businessId, {
          ...cachedCatalog,
          products: cachedCatalog.products.map((item) =>
            item.id === id ? { ...item, stock: savedStock } : item,
          ),
        });
      }
    } catch (error) {
      console.error("Error actualizando stock del producto:", error);
      alert("No se pudo actualizar el stock. Inténtalo de nuevo.");
    } finally {
      setUpdatingStockIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const handleToggleArchived = async (id) => {
    const product = products.find((item) => item.id === id);
    if (!product) return;

    const nextIsActive = !product.isActive;
    const { error } = await supabase
      .from("products")
      .update({ is_active: nextIsActive })
      .eq("id", id);
    if (error) {
      console.error("Error archivando producto:", error);
      return;
    }
    setProducts((current) =>
      current.map((item) =>
        item.id === id ? { ...item, isActive: nextIsActive } : item,
      ),
    );
  };

  // Seleccionar/deseleccionar producto
  const handleSelectProduct = (id) => {
    const newSelected = new Set(selectedProducts);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedProducts(newSelected);
  };

  const handleToggleSelectAllFiltered = () => {
    const filteredIds = filteredProducts.map((product) => product.id);
    const allFilteredSelected =
      filteredIds.length > 0 &&
      filteredIds.every((id) => selectedProducts.has(id));
    const nextSelected = new Set(selectedProducts);

    filteredIds.forEach((id) => {
      if (allFilteredSelected) {
        nextSelected.delete(id);
      } else {
        nextSelected.add(id);
      }
    });

    setSelectedProducts(nextSelected);
  };

  const updateSelectedProductsInBatches = async (updates) => {
    const ids = [...selectedProducts];
    const updatedIds = [];
    if (!businessId) {
      return { ids, updatedIds, error: new Error("No se encontró el negocio.") };
    }

    for (const idBatch of chunkArray(ids, PRODUCT_BULK_BATCH_SIZE)) {
      try {
        const { error } = await supabase
          .from("products")
          .update(updates)
          .in("id", idBatch)
          .eq("business_id", businessId);
        if (error) return { ids, updatedIds, error };
        updatedIds.push(...idBatch);
      } catch (error) {
        return { ids, updatedIds, error };
      }
    }

    return { ids, updatedIds, error: null };
  };

  // Cambiar estado en lote
  const handleBulkToggleStatus = async (newStatus) => {
    const { ids, updatedIds, error } = await updateSelectedProductsInBatches({
      is_sold_out: !newStatus,
    });
    const updatedIdSet = new Set(updatedIds);
    setProducts((current) =>
      current.map((product) =>
        updatedIdSet.has(product.id)
          ? { ...product, isSoldOut: !newStatus }
          : product,
      ),
    );
    if (error) {
      console.error("Error actualizando productos:", error);
      alert(
        updatedIds.length > 0
          ? `Se actualizaron ${updatedIds.length} de ${ids.length} productos. El resto no se pudo actualizar.`
          : "No se pudieron actualizar los productos seleccionados.",
      );
      return;
    }
    setSelectedProducts(new Set());
    setBulkActionsOpen(false);
  };

  // Archivar productos en lote sin romper el historial de pedidos
  const handleBulkDelete = async () => {
    const { ids, updatedIds, error } = await updateSelectedProductsInBatches({
      is_active: false,
    });
    const updatedIdSet = new Set(updatedIds);
    setProducts((current) =>
      current.map((product) =>
        updatedIdSet.has(product.id) ? { ...product, isActive: false } : product,
      ),
    );
    if (error) {
      console.error("Error archivando productos:", error);
      alert(
        updatedIds.length > 0
          ? `Se archivaron ${updatedIds.length} de ${ids.length} productos. El resto no se pudo archivar.`
          : "No se pudieron archivar los productos seleccionados.",
      );
      return;
    }
    setSelectedProducts(new Set());
    setBulkDeleteConfirm(false);
    setBulkActionsOpen(false);
  };

  const handleBulkUnarchive = async () => {
    const { ids, updatedIds, error } = await updateSelectedProductsInBatches({
      is_active: true,
    });
    const updatedIdSet = new Set(updatedIds);
    setProducts((current) =>
      current.map((product) =>
        updatedIdSet.has(product.id) ? { ...product, isActive: true } : product,
      ),
    );
    const cachedCatalog = readCatalogCache(businessId);
    if (Array.isArray(cachedCatalog?.products) && updatedIds.length > 0) {
      writeCatalogCache(businessId, {
        ...cachedCatalog,
        products: cachedCatalog.products.map((product) =>
          updatedIdSet.has(product.id)
            ? { ...product, isActive: true }
            : product,
        ),
      });
    }
    if (error) {
      console.error("Error desarchivando productos:", error);
      alert(
        updatedIds.length > 0
          ? `Se activaron ${updatedIds.length} de ${ids.length} productos. El resto no se pudo activar.`
          : "No se pudieron activar los productos seleccionados.",
      );
      return;
    }
    setSelectedProducts(new Set());
    setBulkActionsOpen(false);
  };

  const handleBulkStockUpdate = async (event) => {
    event.preventDefault();
    const stock = Number(bulkStockValue);
    const ids = [...selectedProducts];
    if (
      !businessId ||
      ids.length === 0 ||
      !Number.isFinite(stock) ||
      stock < 0
    ) {
      alert("Ingresa un stock válido mayor o igual a cero.");
      return;
    }

    setIsUpdatingBulkStock(true);
    let updatedProductsCount = 0;
    try {
      for (const idBatch of chunkArray(ids, PRODUCT_BULK_BATCH_SIZE)) {
        const { data, error } = await supabase
          .from("products")
          .update({ stock })
          .in("id", idBatch)
          .eq("business_id", businessId)
          .select("id, stock");

        if (error) throw error;
        if (!data) throw new Error("No se recibió la actualización de stock.");

        updatedProductsCount += data.length;
        const savedStockById = new Map(
          data.map((product) => [product.id, Number(product.stock || 0)]),
        );
        setProducts((current) =>
          current.map((product) =>
            savedStockById.has(product.id)
              ? { ...product, stock: savedStockById.get(product.id) }
              : product,
          ),
        );

        const cachedCatalog = readCatalogCache(businessId);
        if (Array.isArray(cachedCatalog?.products)) {
          writeCatalogCache(businessId, {
            ...cachedCatalog,
            products: cachedCatalog.products.map((product) =>
              savedStockById.has(product.id)
                ? { ...product, stock: savedStockById.get(product.id) }
                : product,
            ),
          });
        }

        if (data.length !== idBatch.length) {
          throw new Error(
            "No se actualizaron todos los productos del grupo solicitado.",
          );
        }
      }

      setSelectedProducts(new Set());
      setBulkStockEditorOpen(false);
      setBulkStockValue("");
      setBulkActionsOpen(false);
    } catch (error) {
      console.error("Error actualizando el stock de productos:", error);
      alert(
        updatedProductsCount > 0
          ? `Se actualizó el stock de ${updatedProductsCount} de ${ids.length} productos. El resto no se pudo actualizar.`
          : "No se pudo actualizar el stock de los productos seleccionados.",
      );
    } finally {
      setIsUpdatingBulkStock(false);
    }
  };

  const handleBulkPermanentDelete = async () => {
    const ids = [...selectedProducts];
    const { data: productsToDelete, error: productsQueryError } = await supabase
      .from("products")
      .select("id,image_url")
      .in("id", ids);
    if (productsQueryError) {
      console.error(
        "Error consultando imágenes de productos:",
        productsQueryError,
      );
      alert("No se pudieron consultar las imágenes de productos");
      return;
    }

    const { error } = await supabase.from("products").delete().in("id", ids);
    if (error) {
      console.error("Error eliminando productos permanentemente:", error);
      if (error.code === "23503") {
        alert(
          "Algunos productos tienen pedidos asociados y no pueden eliminarse. Usa Archivar para conservar el historial.",
        );
      } else {
        alert("No se pudieron eliminar los productos");
      }
      return;
    }
    const cleanupResults = await Promise.allSettled(
      [
        ...new Set(
          (productsToDelete || []).map((product) => product.image_url),
        ),
      ]
        .filter(Boolean)
        .map((imageUrl) =>
          removeStorageObjectIfUnused("business-assets", imageUrl),
        ),
    );
    const cleanupFailures = cleanupResults.filter(
      (result) => result.status === "rejected",
    );
    cleanupFailures.forEach((result) =>
      console.error(
        "No se pudo limpiar imagen de producto eliminado:",
        result.reason,
      ),
    );
    if (cleanupFailures.length > 0) {
      alert(
        `Los productos se eliminaron, pero no se pudieron borrar ${cleanupFailures.length} imagen(es) de Supabase Storage.`,
      );
    }
    setProducts((current) =>
      current.filter((product) => !selectedProducts.has(product.id)),
    );
    setSelectedProducts(new Set());
    setBulkPermanentDeleteConfirm(false);
    setBulkActionsOpen(false);
  };

  const categoriesList = ["todos", ...new Set(products.map((p) => p.category))];

  const renderQuickInventoryItemForm = (categoryId, categoryName) => {
    if (
      quickInventoryForm !== "item" ||
      !quickInventoryCategoryLocked ||
      quickInventoryItem.categoryId !== categoryId
    ) {
      return null;
    }

    const allowsFraction = units.find(
      (unit) =>
        unit.name.toUpperCase() === quickInventoryItem.unit.toUpperCase(),
    )?.allows_fraction;

    return (
      <form
        onSubmit={saveInventoryItemQuick}
        className="mt-3 space-y-3 rounded-xl border border-white/5 bg-neutral-900/60 p-3"
      >
        <div className="flex items-center justify-between gap-3">
          <p className="text-[10px] font-black uppercase tracking-wide text-white">
            Nuevo insumo · {categoryName}
          </p>
          <button
            type="button"
            onClick={() => {
              setQuickInventoryForm(null);
              setQuickInventoryCategoryLocked(false);
              setQuickInventoryError("");
            }}
            aria-label="Cancelar creación de insumo"
            className="rounded-md p-1 text-neutral-500 hover:bg-white/10 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>
        <input
          autoFocus
          value={quickInventoryItem.name}
          onChange={(event) =>
            setQuickInventoryItem((current) => ({
              ...current,
              name: event.target.value,
            }))
          }
          placeholder="Nombre del insumo"
          maxLength={100}
          required
          className="w-full rounded-lg border border-white/10 bg-neutral-950 px-3 py-2.5 text-xs text-white outline-none placeholder:text-neutral-600 focus:border-emerald-500/50"
        />
        <p className="text-[9px] font-bold uppercase tracking-wide text-neutral-400">
          Unidad y stock inicial
        </p>
        <div className="grid grid-cols-2 gap-2">
          <select
            value={quickInventoryItem.unit}
            required
            onChange={(event) =>
              setQuickInventoryItem((current) => ({
                ...current,
                unit: event.target.value,
              }))
            }
            className="w-full rounded-lg border border-white/10 bg-neutral-950 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500/50"
          >
            <option value="">Seleccionar unidad</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.name}>
                {unit.name}
              </option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            step={allowsFraction ? "0.001" : "1"}
            value={quickInventoryItem.stock}
            onChange={(event) =>
              setQuickInventoryItem((current) => ({
                ...current,
                stock: event.target.value,
              }))
            }
            placeholder="Stock inicial"
            required
            aria-label="Stock inicial del insumo"
            className="w-full rounded-lg border border-white/10 bg-neutral-950 px-3 py-2.5 text-xs text-white outline-none placeholder:text-neutral-600 focus:border-emerald-500/50"
          />
        </div>
        {quickInventoryError && (
          <p role="alert" className="text-[10px] text-amber-300">
            {quickInventoryError}
          </p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingQuickInventory}
            className="rounded-lg bg-emerald-600 px-3 py-2 text-[9px] font-black uppercase text-white hover:bg-emerald-500 disabled:cursor-wait disabled:opacity-50"
          >
            {savingQuickInventory ? "Guardando..." : "Crear insumo"}
          </button>
        </div>
      </form>
    );
  };

  // ========== RENDERIZADO CONDICIONAL ==========

  const spreadsheetCategoryOptions = Array.from(
    new Set(
      [
        ...categoryRecords.map((category) => category.name),
        ...(spreadsheetResult?.products || []).map(
          (product) => product.categoryName,
        ),
      ]
        .map((category) => String(category || "").trim())
        .filter(Boolean),
    ),
  ).sort((left, right) => left.localeCompare(right, "es"));
  const spreadsheetFilteredProducts = (spreadsheetResult?.products || [])
    .map((product, index) => ({ product, index }))
    .filter(({ product }) => {
      const matchesCategory =
        spreadsheetCategoryFilter === "todas"
          ? true
          : spreadsheetCategoryFilter === "__sin_categoria__"
            ? !String(product.categoryName || "").trim()
            : product.categoryName === spreadsheetCategoryFilter;
      const matchesSearch = normalizeProductMatchName(product.name).includes(
        normalizeProductMatchName(spreadsheetSearchQuery),
      );
      return matchesCategory && matchesSearch;
    });
  const spreadsheetEditErrors = [];
  const spreadsheetNames = new Set();
  (spreadsheetResult?.products || []).forEach((product, index) => {
    const rowNumber = index + 2;
    const normalizedName = normalizeProductMatchName(product.name);
    if (!String(product.name || "").trim()) {
      spreadsheetEditErrors.push(`Fila ${rowNumber}: el nombre es obligatorio.`);
    } else if (
      spreadsheetNames.has(normalizedName) &&
      (spreadsheetResult.source !== "catalog" ||
        product.name !== product.originalName)
    ) {
      spreadsheetEditErrors.push(`Fila ${rowNumber}: el nombre del producto está repetido.`);
    }
    if (normalizedName) spreadsheetNames.add(normalizedName);
    if (
      product.price === "" ||
      product.price == null ||
      !Number.isFinite(Number(product.price)) ||
      Number(product.price) < 0
    ) {
      spreadsheetEditErrors.push(`Fila ${rowNumber}: el precio debe ser un número igual o mayor que cero.`);
    }
    if (!String(product.categoryName || "").trim()) {
      spreadsheetEditErrors.push(`Fila ${rowNumber}: selecciona una categoría.`);
    }
    if (String(product.imageUrl || "").trim()) {
      try {
        const imageUrl = new URL(String(product.imageUrl).trim());
        if (!["http:", "https:"].includes(imageUrl.protocol)) {
          throw new Error("URL no válida");
        }
      } catch {
        spreadsheetEditErrors.push(`Fila ${rowNumber}: la imagen debe tener una URL válida que comience con http:// o https://.`);
      }
    }
  });

  if (section === "categorias") {
    return (
      <Categorias
        categories={categories}
        categoryRecords={categoryRecords}
        businessId={businessId}
        products={products} // Envía el array de productos original
        loading={loadingProducts}
        onUpdateCategories={handleUpdateCategories}
        onDeleteCategoryCascade={handleDeleteCategoryCascade} // <--- NUEVO CALLBACK VINCULADO
      />
    );
  }

  // SECCIÓN DE PRODUCTOS
  return (
    <div className="min-h-screen bg-background  text-neutral-200 p-4 md:p-4 font-sans">
      <div className="max-w-7xl mx-auto">
        {/* HEADER DINÁMICO */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-black tracking-tighter">Productos</h1>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleOpenCatalogEditor}
              disabled={loadingProducts || isImportingProducts || !products.length}
              className="flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[9px] font-black uppercase text-amber-200 transition-all hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Edit3 size={13} />
              Editar catálogo
            </button>
            <button
              type="button"
              onClick={handleDownloadProductTemplate}
              disabled={loadingProducts || isDownloadingProductTemplate}
              className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[9px] font-black uppercase text-neutral-200 transition-all hover:border-emerald-500/30 hover:bg-emerald-500/10 disabled:cursor-wait disabled:opacity-50"
            >
              {isDownloadingProductTemplate ? (
                <LoaderCircle size={13} className="animate-spin" />
              ) : (
                <Download size={13} className="text-emerald-400" />
              )}
              Descargar catálogo Excel
            </button>
            <button
              type="button"
              onClick={() => productSpreadsheetInputRef.current?.click()}
              disabled={loadingProducts || isImportingProducts}
              className="flex items-center gap-2 rounded-lg border border-violet-500/25 bg-violet-500/10 px-3 py-2 text-[9px] font-black uppercase text-violet-200 transition-all hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Upload size={13} />
              Cargar Excel
            </button>
            <input
              ref={productSpreadsheetInputRef}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={handleProductSpreadsheetFile}
            />
          </div>
        </div>
        <header className="px-0 pt-2 pb-5  flex-shrink-0">
          {/* Fila Superior: Info y Cierre */}
          <div className="flex items-start justify-between gap-6">
            <div className="space-y-2">
              {/* Indicadores de Estado: Ahora más limpios, sutiles y fáciles de leer */}
              <div className="flex items-center gap-3 flex-wrap select-none">
                <div className="flex items-center gap-2 group">
                  <div className="w-1.5 h-1.5 rounded-full bg-violet-500" />
                  <span className="ml-1 text-[8px] font-black uppercase tracking-widest text-neutral-600">
                    {products.length} Total
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-emerald-500/80" />
                  <span className="ml-1 text-[8px] font-black uppercase tracking-widest text-neutral-600">
                    <span className="text-emerald-400 font-black">
                      {
                        products.filter(
                          (p) =>
                            p.isActive &&
                            !isProductSoldOut(p, inventoryEnabled),
                        ).length
                      }
                    </span>{" "}
                    Activos
                  </span>
                </div>

                {
                  <div className="flex items-center gap-2">
                    <div className="w-1.5 h-1.5 rounded-full bg-rose-500/80" />
                    <span className="ml-1 text-[8px] font-black uppercase tracking-widest text-neutral-600">
                      <span className="text-rose-400 font-black">
                        {
                          products.filter(
                            (p) =>
                              p.isActive &&
                              isProductSoldOut(p, inventoryEnabled),
                          ).length
                        }
                      </span>{" "}
                      Agotados
                    </span>
                  </div>
                }

                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-slate-500/80" />
                  <span className="ml-1 text-[8px] font-black uppercase tracking-widest text-neutral-600">
                    <span className="text-slate-300 font-black">
                      {products.filter((p) => !p.isActive).length}
                    </span>{" "}
                    Archivados
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Fila Inferior: Botonera Estilizada */}
          <div className="flex items-center justify-between gap-2 mt-4 flex-wrap w-full">
            {/* Vista Normal: Botones de Nuevo Item y Seleccionar */}
            {!isSelectionMode && (
              <>
                <button
                  onClick={handleNewProduct}
                  className="px-4 py-2 rounded-lg border text-[9px] font-black uppercase active:scale-95 transition-all flex items-center gap-2 bg-white/[0.03] border-white/[0.08] text-white hover:bg-white/[0.08] hover:border-white/[0.15]"
                >
                  <Plus size={11} className="text-violet-400" /> Nuevo
                </button>

                <button
                  onClick={() => {
                    setIsSelectionMode(!isSelectionMode);
                    setSelectedProducts(new Set());
                  }}
                  className="px-4 py-2 rounded-lg border text-[9px] font-black uppercase active:scale-95 transition-all flex items-center gap-2"
                  style={{
                    background: "rgba(255,255,255,0.02)",
                    borderColor: "rgba(255,255,255,0.05)",
                    color: "#9ca3af",
                  }}
                >
                  <CheckCircle2 size={11} />
                  Seleccionar
                </button>
              </>
            )}

            {/* En selección, los controles viven en barras flotantes inferiores. */}
            {isSelectionMode && (
              <>
                <div className="fixed bottom-4 left-4 right-4 md:left-24 md:right-8 z-50 flex items-center gap-2 rounded-2xl border border-white/10 bg-neutral-950/95 p-3 shadow-2xl shadow-black/50 backdrop-blur-xl">
                  <button
                    onClick={handleToggleSelectAllFiltered}
                    aria-pressed={
                      filteredProducts.length > 0 &&
                      filteredProducts.every((product) =>
                        selectedProducts.has(product.id),
                      )
                    }
                    className="min-w-0 flex-1 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2.5 text-center text-[9px] font-black uppercase tracking-wide text-sky-300 active:scale-95 transition-all"
                  >
                    {filteredProducts.length > 0 &&
                    filteredProducts.every((product) =>
                      selectedProducts.has(product.id),
                    )
                      ? "Quitar selección"
                      : "Seleccionar todo"}
                  </button>
                  {selectedProducts.size > 0 && (
                    <button
                      onClick={() => setBulkActionsOpen((open) => !open)}
                      aria-label={`${selectedProducts.size} ${selectedProducts.size === 1 ? "ítem seleccionado" : "ítems seleccionados"}`}
                      className="min-w-0 flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-center text-[9px] font-black uppercase tracking-wide text-amber-300 active:scale-95 transition-all"
                    >
                      Acciones
                      <span className="rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[9px] font-mono normal-case text-amber-200">
                        {selectedProducts.size}
                      </span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setIsSelectionMode(false);
                      setSelectedProducts(new Set());
                      setBulkActionsOpen(false);
                    }}
                    className="min-w-0 flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-center text-[9px] font-black uppercase tracking-wide text-emerald-300 active:scale-95 transition-all"
                  >
                    <CheckCircle2 size={12} />
                    Terminado
                  </button>
                </div>

                {bulkActionsOpen && selectedProducts.size > 0 && (
                  <>
                    <button
                      aria-label="Cerrar acciones masivas"
                      onClick={() => setBulkActionsOpen(false)}
                      className="fixed inset-0 z-40 bg-black/30"
                    />
                    <div
                      role="dialog"
                      aria-label="Acciones para productos seleccionados"
                      className="fixed bottom-24 left-4 right-4 md:left-24 md:right-8 z-50 max-h-[calc(100vh-8rem)] overflow-y-auto rounded-2xl border border-white/10 bg-neutral-950/95 p-4 shadow-2xl shadow-black/60 backdrop-blur-xl"
                    >
                      <div className="mb-3 flex items-center justify-between">
                        <div>
                          <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400">
                            Acciones masivas
                          </p>
                          <p className="mt-1 text-[11px] text-neutral-600">
                            Aplicar a {selectedProducts.size} seleccionado
                            {selectedProducts.size === 1 ? "" : "s"}
                          </p>
                        </div>
                        <button
                          onClick={() => setBulkActionsOpen(false)}
                          className="rounded-lg p-1.5 text-neutral-500 hover:bg-white/5 hover:text-white"
                          aria-label="Cerrar acciones"
                        >
                          <X size={15} />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
                        {canActivateSelected && (
                          <button
                            onClick={() => handleBulkToggleStatus(true)}
                            className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-[9px] font-black uppercase tracking-wide text-emerald-300 active:scale-95"
                          >
                            Habilitar venta
                          </button>
                        )}
                        {canExhaustSelected && (
                          <button
                            onClick={() => handleBulkToggleStatus(false)}
                            className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-3 text-[9px] font-black uppercase tracking-wide text-rose-300 active:scale-95"
                          >
                            Agotar
                          </button>
                        )}
                        {canArchiveSelected && (
                          <button
                            onClick={() => setBulkDeleteConfirm(true)}
                            className="flex items-center justify-center gap-1.5 rounded-xl border border-violet-500/30 bg-violet-500/10 px-3 py-3 text-[9px] font-black uppercase tracking-wide text-violet-300 active:scale-95"
                          >
                            <Archive size={12} />
                            Archivar
                          </button>
                        )}
                        {canUnarchiveSelected && (
                          <button
                            onClick={handleBulkUnarchive}
                            className="flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-[9px] font-black uppercase tracking-wide text-emerald-200 active:scale-95"
                          >
                            <CheckCircle2 size={12} />
                            Activar seleccionados
                          </button>
                        )}
                        {inventoryEnabled && (
                          <button
                            onClick={() =>
                              setBulkStockEditorOpen((open) => !open)
                            }
                            aria-expanded={bulkStockEditorOpen}
                            className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-3 text-[9px] font-black uppercase tracking-wide text-sky-300 active:scale-95"
                          >
                            Cambiar stock
                          </button>
                        )}
                        <button
                          onClick={() => setBulkPermanentDeleteConfirm(true)}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-3 text-[9px] font-black uppercase tracking-wide text-red-300 active:scale-95"
                        >
                          <Trash2 size={12} />
                          Eliminar
                        </button>
                      </div>
                      {inventoryEnabled && bulkStockEditorOpen && (
                        <form
                          onSubmit={handleBulkStockUpdate}
                          className="mt-3 flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3 sm:flex-row sm:items-end"
                        >
                          <label className="flex-1 text-[9px] font-black uppercase tracking-widest text-neutral-400">
                            Nuevo stock para todos los seleccionados
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={bulkStockValue}
                              onChange={(event) =>
                                setBulkStockValue(event.target.value)
                              }
                              required
                              disabled={isUpdatingBulkStock}
                              className="mt-2 w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2 text-sm font-semibold text-white outline-none focus:border-sky-500/50"
                              placeholder="Cantidad"
                            />
                          </label>
                          <button
                            type="submit"
                            disabled={
                              isUpdatingBulkStock ||
                              bulkStockValue === "" ||
                              !Number.isFinite(Number(bulkStockValue)) ||
                              Number(bulkStockValue) < 0
                            }
                            className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2 text-[9px] font-black uppercase tracking-wide text-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isUpdatingBulkStock ? "Guardando..." : "Aplicar"}
                          </button>
                        </form>
                      )}
                      <button
                        onClick={() => {
                          setSelectedProducts(new Set());
                          setBulkActionsOpen(false);
                        }}
                        className="mt-3 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[9px] font-black uppercase tracking-wide text-neutral-400 hover:bg-white/[0.06] hover:text-white"
                      >
                        Limpiar selección
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </header>

        {/* BÚSQUEDA TÉCNICA */}
        <div className="bg-neutral-900/30 border border-white/5 p-4 rounded-2xl mb-8 space-y-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1 group">
              <Search
                className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-600 group-focus-within:text-violet-500 transition-colors"
                size={14}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="BUSCAR NOMBRE O CATEGORÍA..."
                className="w-full bg-neutral-900/50 border border-white/5 rounded-xl py-3 pl-10 pr-10 text-[10px] font-mono outline-none focus:border-violet-500/40 transition-all placeholder:text-neutral-700"
              />
            </div>
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="px-6 py-3 bg-neutral-800 rounded-xl text-[10px] font-black uppercase tracking-widest border border-white/5 hover:border-white/20 transition-all"
              >
                Limpiar
              </button>
            )}
          </div>

          {/* Filtros */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="text-[8px] font-black text-neutral-600 uppercase tracking-widest ml-1 block mb-2">
                Categoría
              </label>
              <select
                value={filterCategory}
                onChange={(e) => setFilterCategory(e.target.value)}
                className="w-full bg-neutral-900 border border-white/5 rounded-xl py-2.5 px-3 text-[10px] font-mono text-neutral-300 uppercase focus:border-violet-500/40 outline-none transition-all cursor-pointer"
              >
                {categoriesList.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === "todos" ? "Todas" : cat}
                  </option>
                ))}
              </select>
            </div>
            <div>
                <label className="text-[8px] font-black text-neutral-600 uppercase tracking-widest ml-1 block mb-2">
                  Estado
                </label>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="w-full bg-neutral-900 border border-white/5 rounded-xl py-2.5 px-3 text-[10px] font-mono text-neutral-300 uppercase focus:border-violet-500/40 outline-none transition-all cursor-pointer"
                >
                  <option value="todos">Todos</option>
                  <option value="activos">Activos</option>
                  {inventoryEnabled && (
                    <option value="bajo_stock">Bajo stock</option>
                  )}
                  <option value="agotados">Agotados</option>
                  <option value="archivados">Archivados</option>
                </select>
            </div>
            <div>
              <label className="text-[8px] font-black text-neutral-600 uppercase tracking-widest ml-1 block mb-2">
                Ordenar
              </label>
              <div className="flex gap-2">
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  className="min-w-0 flex-1 bg-neutral-900 border border-white/5 rounded-xl py-2.5 px-3 text-[10px] font-mono text-neutral-300 uppercase focus:border-violet-500/40 outline-none transition-all cursor-pointer"
                >
                  <option value="order">Orden del catálogo</option>
                  <option value="name">Por Nombre</option>
                  <option value="price-asc">Precio: Menor</option>
                  <option value="price-desc">Precio: Mayor</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setViewMode((current) =>
                      current === "grid" ? "list" : "grid",
                    )
                  }
                  aria-label={`Cambiar a vista ${viewMode === "grid" ? "de filas" : "de cuadrícula"}`}
                  aria-pressed={viewMode === "list"}
                  title={`Cambiar a vista ${viewMode === "grid" ? "de filas" : "de cuadrícula"}`}
                  className="flex shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] px-3 text-neutral-300 transition-colors hover:border-violet-500/40 hover:bg-violet-500/10 hover:text-violet-200"
                >
                  {viewMode === "grid" ? (
                    <List size={16} aria-hidden="true" />
                  ) : (
                    <LayoutGrid size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* CONTENIDO PRINCIPAL */}
        <div
          className={`grid ${
            viewMode === "list"
              ? "grid-cols-1 gap-0 border-t border-white/10"
              : "grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-6"
          }`}
        >
          {loadingProducts ? (
            <SubLoading
              label="Cargando productos"
              className="col-span-full py-20"
              dotClassName="bg-violet-400"
            />
          ) : filteredProducts.length === 0 ? (
            <div className="col-span-full py-20 text-center">
              <Search size={48} className="mx-auto text-neutral-600 mb-2" />
              <p className="text-sm font-bold uppercase text-neutral-500 tracking-widest">
                No hay productos
              </p>
            </div>
          ) : (
            visibleProducts.map((item) => (
              <div
                key={item.id}
                onClick={() => {
                  if (isSelectionMode) {
                    handleSelectProduct(item.id);
                  } else {
                    handleEditProduct(item);
                  }
                }}
                className={`group flex cursor-pointer transition-all duration-200 ${
                  viewMode === "list"
                    ? "min-h-14 w-full flex-row flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-white/[0.07] px-2 py-1 hover:bg-white/[0.035] sm:min-h-16 sm:flex-nowrap sm:gap-3 sm:px-3 sm:py-2"
                    : "h-full flex-col justify-between overflow-hidden rounded-2xl border transition-all duration-300 hover:shadow-xl hover:shadow-violet-500/10"
                } ${
                  viewMode === "list"
                    ? ""
                    : !item.isActive
                      ? "bg-slate-500/5 border-slate-500/20 hover:border-slate-400/40 hover:bg-slate-500/10"
                      : !isProductSoldOut(item, inventoryEnabled)
                        ? "bg-neutral-900/40 border-white/5 hover:border-violet-500/30 hover:bg-neutral-900/60"
                        : "bg-red-500/5 border-red-500/20 hover:border-red-500/40 hover:bg-red-500/10"
                }`}
              >
                {viewMode === "list" && isSelectionMode && (
                  <input
                    type="checkbox"
                    checked={selectedProducts.has(item.id)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => handleSelectProduct(item.id)}
                    aria-label={`Seleccionar ${item.name}`}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-violet-500"
                  />
                )}
                {/* SECCIÓN SUPERIOR: Imagen fija */}
                <div
                  className={`relative overflow-hidden bg-neutral-800 flex-shrink-0 ${
                    viewMode === "list"
                      ? "h-8 w-8 min-w-8 self-center rounded-md border border-white/10 shadow-sm shadow-black/20 sm:h-10 sm:w-10 sm:min-w-10 sm:rounded-lg"
                      : "w-full h-32 sm:h-40"
                  } ${
                    !item.image && draggingCardImageId === item.id
                      ? "ring-2 ring-inset ring-violet-400"
                      : ""
                  }`}
                  onDragEnter={(event) => handleCardImageDragEnter(event, item)}
                  onDragOver={(event) => {
                    if (item.image) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                  }}
                  onDragLeave={(event) => {
                    if (!item.image && !event.currentTarget.contains(event.relatedTarget)) {
                      setDraggingCardImageId(null);
                    }
                  }}
                  onDrop={(event) => handleCardImageDrop(event, item)}
                >
                  <img
                    src={item.image || defaultImg} // Si no hay string de imagen, usa el default de inmediato
                    alt={item.name}
                    onError={handleImageError} // Si hay un string pero el enlace está roto, activa el fallback
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover transition-all duration-500 group-hover:scale-105"
                  />
                  {/* Badge Estado Superior Izquierda */}
                  {viewMode !== "list" &&
                    (!item.isActive || inventoryEnabled || item.isSoldOut) && (
                  <div className="absolute top-2 left-2">
                    {/* Badge Estado */}
                    <div
                      className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                        !item.isActive
                          ? "bg-slate-500/80 text-slate-100 border-slate-400/30"
                          : isProductSoldOut(item, inventoryEnabled)
                            ? "bg-red-500 text-red-fff border-red-500/30"
                            : inventoryEnabled && isProductLowStock(item)
                              ? "bg-amber-500/20 text-amber-300 border-amber-400/30"
                              : "bg-emerald-500 text-fff border-emerald-500/30"
                      }`}
                    >
                      {!item.isActive
                        ? "Archivado"
                        : isProductSoldOut(item, inventoryEnabled)
                          ? "Agotado"
                          : inventoryEnabled && isProductLowStock(item)
                            ? "Bajo stock"
                            : "Activo"}
                    </div>
                  </div>
                  )}

                  {/* Checkbox o Botón Archivar Superior Derecha */}
                  {viewMode !== "list" && (
                    <div className="absolute top-2 right-2">
                    {isSelectionMode ? (
                      <input
                        type="checkbox"
                        checked={selectedProducts.has(item.id)}
                        onChange={(e) => {
                          e.stopPropagation();
                          handleSelectProduct(item.id);
                        }}
                        className="w-6 h-6 rounded cursor-pointer accent-violet-500"
                      />
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteConfirm(item.id);
                        }}
                        className="rounded-lg border border-red-500/30 bg-red-500/20 p-1.5 text-red-400 transition-colors hover:bg-red-500/30"
                        title="Eliminar producto"
                        aria-label={`Eliminar producto ${item.name}`}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                    </div>
                  )}
                </div>

                {/* SECCIÓN INTERMEDIA: Datos del Producto */}
                <div
                  className={
                    viewMode === "list"
                      ? "flex min-w-0 flex-1 items-center gap-3"
                      : "flex flex-1 flex-col justify-between gap-1 p-3 sm:p-4"
                  }
                >
                  {/* Bloque de Textos */}
                  <div
                    className={
                      viewMode === "list"
                        ? "flex min-w-0 flex-1 flex-col items-start justify-center gap-0"
                        : ""
                    }
                  >
                    {/* Categoría */}
                    <span
                      className={
                        viewMode === "list"
                          ? "hidden max-w-40 truncate text-[9px] font-medium text-neutral-500 sm:block"
                          : "block h-3.5 overflow-hidden text-[9px] font-bold uppercase tracking-widest text-violet-400 sm:text-[10px]"
                      }
                    >
                      {item.category}
                    </span>

                    {/* Título */}
                    <h3
                      className={
                        viewMode === "list"
                          ? "w-full min-w-0 line-clamp-1 text-[13px] font-semibold text-neutral-100"
                          : "mt-0.5 min-w-0 line-clamp-1 text-xs font-black uppercase tracking-wide text-neutral-100 sm:text-sm"
                      }
                      title={item.name}
                    >
                      {item.name}
                    </h3>
                  </div>

                  {/* Bloque de Precio */}
                  <div
                    className={`shrink-0 ${
                      viewMode === "list"
                        ? "flex min-w-20 items-center justify-end sm:min-w-24"
                        : "pt-1"
                    }`}
                  >
                    <span
                      className={`text-[8px] sm:text-[9px] font-bold text-neutral-500 uppercase tracking-wider leading-none ${
                        viewMode === "list" ? "hidden" : "block"
                      }`}
                    >
                      Precio
                    </span>
                    <p
                      className={
                        viewMode === "list"
                          ? "text-xs font-semibold tabular-nums text-neutral-100 sm:text-sm"
                          : "mt-0.5 text-base font-black leading-tight tracking-tight tabular-nums text-white sm:text-lg"
                      }
                    >
                      {item.price.toLocaleString("es-CO", {
                        style: "currency",
                        currency: "COP",
                        minimumFractionDigits: 0,
                        maximumFractionDigits: 0,
                      })}
                    </p>
                  </div>
                </div>

                {/* SECCIÓN INFERIOR: Acciones de estado */}
                <div
                  className={
                    viewMode === "list"
                      ? "flex w-full shrink-0 items-center justify-end gap-0.5 border-t border-white/[0.05] pt-0.5 sm:w-auto sm:gap-1 sm:border-l sm:border-t-0 sm:border-white/10 sm:pt-0 sm:pl-2"
                      : "pb-2"
                  }
                >
                  <div
                    className={
                      viewMode === "list"
                        ? "flex items-center gap-1.5"
                        : `grid grid-cols-1 gap-2 border-t border-white/5 px-2 pt-2.5 ${
                            inventoryEnabled
                              ? "sm:grid-cols-2 md:px-3"
                              : "sm:grid-cols-1 md:px-3"
                          }`
                    }
                  >
                    {inventoryEnabled && (
                      <div
                        className={
                          viewMode === "list"
                            ? "flex items-center"
                            : "col-span-full flex justify-center"
                        }
                      >
                        {(() => {
                          const productUnit =
                            units.find((unit) => unit.id === item.unitId) ||
                            units.find((unit) => unit.name === "UNIDAD");
                          const unitName = productUnit?.name || "UNIDAD";
                          const stockStep = productUnit?.allows_fraction
                            ? 0.1
                            : 1;
                          const stockLabel = formatStockQuantity(item.stock);

                          return isSelectionMode ? (
                            <div
                              className={`flex items-center rounded-lg border border-white/10 ${
                                viewMode === "list"
                                  ? "h-7 min-w-7 justify-center bg-white/[0.025] px-1"
                                  : "min-w-16 flex-col bg-black/75 px-3 py-1 text-white"
                              }`}
                              aria-label={`${unitName}: ${stockLabel}`}
                            >
                              <span
                                className={`text-[8px] font-bold uppercase tracking-wider text-neutral-400 ${
                                  viewMode === "list" ? "hidden" : ""
                                }`}
                              >
                                {unitName}
                              </span>
                              <span
                                className={
                                  viewMode === "list"
                                    ? "text-[11px] font-semibold tabular-nums text-neutral-200"
                                    : "text-sm font-black tabular-nums"
                                }
                              >
                                {Number(item.stock || 0) > 99 ? "99+" : stockLabel}
                              </span>
                            </div>
                          ) : (
                            <div
                              role="group"
                              aria-label={`${item.name}: ${stockLabel} ${unitName}`}
                              title={`${stockLabel} ${unitName}`}
                              className={`flex items-center justify-center gap-1 ${
                                viewMode === "list"
                                  ? "w-auto rounded-lg border border-white/10 bg-white/[0.025] p-0.5"
                                  : "w-full max-w-[267px] rounded-xl bg-neutral-800/40 p-2 sm:gap-2 sm:p-3"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleAdjustStock(item.id, -stockStep);
                                }}
                                disabled={
                                  updatingStockIds.has(item.id) ||
                                  Number(item.stock || 0) <= 0
                                }
                                aria-label={`Disminuir ${unitName} de ${item.name}`}
                                title={`Disminuir ${stockStep} ${unitName}`}
                                className={`shrink-0 rounded-md disabled:cursor-not-allowed disabled:opacity-40 ${
                                  viewMode === "list"
                                    ? "h-6 w-6 p-0 text-neutral-500 transition-colors hover:bg-white/[0.08] hover:text-rose-300"
                                    : "rounded-lg p-1.5 text-neutral-500 transition-colors hover:bg-neutral-700 hover:text-red-400 sm:p-2"
                                }`}
                              >
                                {viewMode === "list" ? (
                                  <Minus size={12} />
                                ) : (
                                  <ArrowDownRight
                                    size={16}
                                    className="sm:h-[18px] sm:w-[18px]"
                                  />
                                )}
                              </button>
                              <span
                                className={`flex min-w-0 items-center justify-center gap-0 text-center ${
                                  viewMode === "list"
                                    ? "h-6 min-w-7 flex-row px-1 text-[11px] text-neutral-200"
                                    : "flex-1 flex-col rounded-lg border border-white/10 bg-neutral-700 px-1 py-2 text-white sm:px-3 sm:py-1"
                                }`}
                              >
                                <span
                                  className={`shrink-0 text-[8px] font-bold uppercase tracking-wider text-neutral-400 sm:text-[9px] ${
                                    viewMode === "list" ? "hidden" : ""
                                  }`}
                                >
                                  {unitName}
                                </span>
                                <span
                                  className={`min-w-0 truncate font-black leading-tight tabular-nums ${
                                    viewMode === "list"
                                      ? "text-[11px]"
                                      : "text-base sm:text-lg"
                                  } ${
                                    Number(item.stock) < 0
                                      ? "text-red-400"
                                      : "text-white"
                                  }`}
                                >
                                  {stockLabel}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleAdjustStock(item.id, stockStep);
                                }}
                                disabled={updatingStockIds.has(item.id)}
                                aria-label={`Aumentar ${unitName} de ${item.name}`}
                                title={`Aumentar ${stockStep} ${unitName}`}
                                className={`shrink-0 rounded-md disabled:cursor-wait disabled:opacity-40 ${
                                  viewMode === "list"
                                    ? "h-6 w-6 p-0 text-neutral-500 transition-colors hover:bg-white/[0.08] hover:text-emerald-300"
                                    : "rounded-lg p-1.5 text-neutral-500 transition-colors hover:bg-neutral-700 hover:text-emerald-400 sm:p-2"
                                }`}
                              >
                                {viewMode === "list" ? (
                                  <Plus size={12} />
                                ) : (
                                  <ArrowUpRight
                                    size={16}
                                    className="sm:h-[18px] sm:w-[18px]"
                                  />
                                )}
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    )}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleArchived(item.id);
                      }}
                      aria-label={
                        item.isActive
                          ? "Archivar producto"
                          : "Desarchivar producto"
                      }
                      className={`flex items-center justify-center rounded-lg font-bold uppercase leading-none transition-all ${
                        viewMode === "list"
                          ? "h-7 w-7 shrink-0 rounded-md text-neutral-400 hover:bg-white/[0.06] hover:text-violet-300 sm:h-8 sm:w-8"
                          : "min-h-10 w-full min-w-0 gap-2 whitespace-nowrap px-3 py-2 text-[9px] tracking-normal active:scale-95"
                      } ${
                        viewMode === "list"
                          ? ""
                          : item.isActive
                            ? "bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                            : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white"
                      }`}
                      title={item.isActive ? "Archivar" : "Desarchivar"}
                    >
                      <Archive size={viewMode === "list" ? 13 : 16} />
                      {viewMode !== "list" && (
                        <span>
                          {item.isActive ? "Archivar" : "Desarchivar"}
                        </span>
                      )}
                    </button>

                    {/* Cambiar disponibilidad */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleSoldOut(item.id);
                      }}
                      aria-label={
                        isProductSoldOut(item, inventoryEnabled)
                          ? "Marcar como disponible"
                          : "Marcar como agotado"
                      }
                      disabled={
                        inventoryEnabled && Number(item.stock) <= 0
                      }
                      className={`flex items-center justify-center rounded-lg font-bold uppercase leading-none transition-colors ${
                        viewMode === "list"
                          ? "h-7 w-7 shrink-0 rounded-md border border-white/10 bg-white/[0.025] text-neutral-400 hover:bg-white/[0.06] sm:h-8 sm:w-8"
                          : "min-h-10 w-full min-w-0 gap-2 whitespace-nowrap px-3 py-2 text-[9px] tracking-normal"
                      } ${
                        viewMode !== "list" &&
                        (isProductSoldOut(item, inventoryEnabled)
                          ? "bg-red-500"
                          : "bg-emerald-500")
                      }`}
                      title={
                        inventoryEnabled && Number(item.stock) <= 0
                          ? "Agotado: actualiza el stock para marcarlo disponible"
                          : item.isSoldOut
                            ? "Agotado"
                            : "Disponible"
                      }
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isProductSoldOut(item, inventoryEnabled)
                            ? "bg-rose-400"
                            : "bg-emerald-400"
                        }`}
                      />
                      {viewMode !== "list" && (
                        <span>
                          {isProductSoldOut(item, inventoryEnabled)
                            ? "Agotado"
                            : "Disponible"}
                        </span>
                      )}
                    </button>
                    {viewMode === "list" && !isSelectionMode && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setDeleteConfirm(item.id);
                        }}
                        aria-label={`Eliminar producto ${item.name}`}
                        title="Eliminar producto"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300 sm:h-8 sm:w-8"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
          {!loadingProducts &&
            visibleProductCount < filteredProducts.length && (
              <div
                ref={productListSentinelRef}
                aria-hidden="true"
                className="col-span-full h-1"
              />
            )}
        </div>

        {/* MODAL DE EDICIÓN / NUEVO PRODUCTO */}
        {isModalOpen && (
          <div className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-black/95 backdrop-blur-xl">
            <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-neutral-900">
              {/* Header Premium - Responsive */}
              <div className="relative overflow-hidden flex-shrink-0">
                <div className="relative mx-auto flex w-full max-w-7xl items-center justify-between gap-3 border-b border-white/5 px-4 py-4 sm:px-6 md:px-8 lg:px-10">
                  <div className="flex items-center gap-2 sm:gap-3 md:gap-4 min-w-0">
                    <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-violet-500/10">
                      {editingId ? (
                        <Edit3
                          size={20}
                          className="sm:w-6 sm:h-6 text-violet-400"
                        />
                      ) : (
                        <Plus
                          size={20}
                          className="sm:w-6 sm:h-6 text-violet-400"
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-lg font-bold leading-tight tracking-tight text-white sm:text-2xl">
                        {editingId ? "Editar" : "Crear"} Producto
                      </h2>
                    </div>
                  </div>
                  <button
                    onClick={closeProductModal}
                    className="p-2 sm:p-3 hover:bg-white/10 rounded-lg sm:rounded-2xl transition-all text-neutral-400 hover:text-white flex-shrink-0"
                  >
                    <X size={24} className="sm:w-7 sm:h-7" />
                  </button>
                </div>
              </div>

              {/* Contenido Principal - Responsive */}
              <div ref={productModalScrollRef} className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4 sm:gap-6 sm:p-6 md:flex-row md:items-start md:gap-8 md:p-8 lg:p-10">
                {/* Panel Izquierdo: Imagen y Estado */}
                <div className="flex w-full flex-shrink-0 flex-col gap-5 rounded-2xl border border-white/5 bg-neutral-950/40 p-4 sm:p-5 md:w-[30%] md:max-w-sm">
                  <div className="border-b border-white/5 pb-3">
                    <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
                      Presentación
                    </p>
                    <p className="mt-1 text-xs text-neutral-400">
                      Imagen, disponibilidad y visibilidad del catálogo.
                    </p>
                  </div>
                  {/* Imagen - Premium */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Imagen
                      </label>
                    </div>
                    <div
                      className={`group relative flex aspect-[4/3] cursor-pointer flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border bg-neutral-800 text-neutral-400 transition-colors hover:border-white/20 hover:text-white sm:aspect-square ${
                        isProductImageDragging
                          ? "border-2 border-dashed border-violet-400"
                          : "border-white/10"
                      }`}
                      onDragEnter={(event) => {
                        if (!event.dataTransfer.types.includes("Files")) return;
                        event.preventDefault();
                        setIsProductImageDragging(true);
                      }}
                      onDragOver={(event) => {
                        if (event.dataTransfer.types.includes("Files")) {
                          event.preventDefault();
                        }
                      }}
                      onDragLeave={(event) => {
                        if (
                          !event.currentTarget.contains(event.relatedTarget)
                        ) {
                          setIsProductImageDragging(false);
                        }
                      }}
                      onDrop={handleProductImageDrop}
                    >
                      {formData.image ? (
                        <>
                          <img
                            src={formData.image || defaultImg}
                            onError={handleImageError}
                            className="absolute inset-0 w-full h-full object-cover transition-all"
                            alt="Producto"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/20 to-transparent group-hover:from-black/40 transition-all" />
                          <div className="absolute inset-x-0 bottom-0 flex flex-row items-center justify-center gap-3 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3 pb-3 pt-10 opacity-100 transition-opacity md:inset-0 md:flex-col md:bg-transparent md:p-0 md:opacity-0 md:group-hover:opacity-100">
                            <label className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-neutral-900/80 p-2.5 transition-colors hover:bg-neutral-800">
                              <Camera
                                size={20}
                                strokeWidth={1}
                                className="sm:w-6 sm:h-6 text-violet-300"
                              />
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={handleProductImageFile}
                              />
                            </label>
                            <button
                              type="button"
                              onClick={handleDeleteImage}
                              aria-label="Eliminar imagen del producto"
                              className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-white/15 bg-neutral-900/80 p-2.5 text-neutral-300 transition-colors hover:border-red-400/30 hover:bg-red-500/15 hover:text-red-300"
                              title="Eliminar imagen"
                            >
                              <Trash2
                                size={20}
                                className="sm:w-6 sm:h-6 text-red-300"
                              />
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="relative z-10 text-center">
                            <div className="p-2 sm:p-3 bg-violet-500/20 border border-violet-400/30 rounded-lg sm:rounded-2xl inline-block mb-2 sm:mb-3">
                              <Camera
                                size={24}
                                strokeWidth={1}
                                className="sm:w-8 sm:h-8 text-violet-400"
                              />
                            </div>
                            <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] block text-white mb-2">
                              Subir Imagen
                            </span>
                            <span className="text-[7px] sm:text-[8px] text-neutral-400 block mb-2 font-bold">
                              Se guarda en WebP o PNG según el navegador
                            </span>
                            <span className="text-[7px] sm:text-[8px] text-neutral-500 block font-semibold">
                              Click para seleccionar
                            </span>
                          </div>
                          <input
                            type="file"
                            accept="image/*"
                            className="absolute inset-0 z-20 cursor-pointer opacity-0"
                            onChange={handleProductImageFile}
                          />
                        </>
                      )}
                      {isProductImageDragging && (
                        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-violet-950/75 text-xs font-bold text-violet-100">
                          Suelta la imagen del producto aquí
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Estado - Switch Premium */}
                  {editingId && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <label className="text-[9px] sm:text-[10px] font-black uppercase text-violet-400 tracking-widest">
                          Estado
                        </label>
                      </div>
                      <div>
                        <div className="grid grid-cols-1 gap-1.5">
                          <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
                            <span className="text-[9px] font-semibold uppercase tracking-wider text-neutral-400">
                              Disponibilidad
                            </span>
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`text-[11px] font-semibold ${
                                  !editingProduct?.isSoldOut
                                    ? "text-emerald-400"
                                    : "text-red-400"
                                }`}
                              >
                                {editingProduct?.isSoldOut
                                  ? "Agotado"
                                  : "Disponible"}
                              </span>
                              <button
                                onClick={() => handleToggleSoldOut(editingId)}
                                className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors ${
                                  !editingProduct?.isSoldOut
                                    ? "bg-emerald-500"
                                    : "bg-red-500"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                    !editingProduct?.isSoldOut
                                      ? "translate-x-5 sm:translate-x-5.5"
                                      : "translate-x-0.5 sm:translate-x-1"
                                  }`}
                                />
                              </button>
                            </div>
                          </div>

                          {/* Archivado */}
                          <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
                            <span className="text-[9px] font-semibold uppercase tracking-wider text-neutral-400">
                              Archivado
                            </span>
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`text-[11px] font-semibold ${
                                  editingProduct?.isActive
                                    ? "text-slate-400"
                                    : "text-violet-400"
                                }`}
                              >
                                {editingProduct?.isActive
                                  ? "No"
                                  : "Sí"}
                              </span>
                              <button
                                onClick={() => handleToggleArchived(editingId)}
                                aria-label="Cambiar estado de archivado"
                                className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors ${
                                  editingProduct?.isActive
                                    ? "bg-neutral-700"
                                    : "bg-violet-500"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                    editingProduct?.isActive
                                      ? "translate-x-0.5 sm:translate-x-1"
                                      : "translate-x-5 sm:translate-x-5.5"
                                  }`}
                                />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {inventoryEnabled && (
                  <>
                  <div className="space-y-2 border-t border-white/5 pt-4">
                    <label className="text-[9px] font-semibold uppercase tracking-wider text-neutral-400">
                      Stock del producto ({selectedUnit?.name || "UNIDAD"})
                    </label>
                    <div className="flex items-center justify-center gap-3 rounded-xl bg-white/[0.03] p-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          setFormData((current) => ({
                            ...current,
                            stock: Math.max(
                              0,
                              Number(current.stock || 0) - stockStep,
                            ),
                          }))
                        }
                        aria-label="Disminuir stock del producto"
                        className="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-white/5 hover:text-red-400"
                      >
                        <ArrowDownRight size={18} />
                      </button>
                      <input
                        ref={stockInputRef}
                        type="number"
                        min="0"
                        step={selectedUnit?.allows_fraction ? "0.001" : "1"}
                        value={formData.stock}
                        onChange={(e) =>
                          setFormData({ ...formData, stock: e.target.value })
                        }
                        className={`w-32 appearance-none rounded-lg border border-white/10 bg-neutral-900/70 px-3 py-2 text-center text-lg font-bold tabular-nums outline-none transition focus:border-violet-400/50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${
                          Number(formData.stock) < 0 ? "text-red-400" : "text-white"
                        }`}
                        aria-label="Stock del producto"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setFormData((current) => ({
                            ...current,
                            stock: Number(current.stock || 0) + stockStep,
                          }))
                        }
                        aria-label="Aumentar stock del producto"
                        className="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-white/5 hover:text-emerald-400"
                      >
                        <ArrowUpRight size={18} />
                      </button>
                    </div>
                    <p className="text-[9px] text-neutral-500">
                      Existencias disponibles en {selectedUnit?.name || "UNIDAD"}.
                    </p>
                  </div>
                  <div className="space-y-2 border-t border-white/5 pt-4">
                    <label
                      htmlFor="product-min-stock"
                      className="text-[9px] font-semibold uppercase tracking-wider text-neutral-400"
                    >
                      Avisar con stock igual o menor a ({selectedUnit?.name || "UNIDAD"})
                    </label>
                    <input
                      id="product-min-stock"
                      type="number"
                      min="0"
                      step="any"
                      value={formData.minStock}
                      onChange={(e) =>
                        setFormData({ ...formData, minStock: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/10 bg-neutral-900/70 px-3 py-2 text-sm font-semibold text-white outline-none transition focus:border-violet-400/50"
                      aria-label="Umbral de stock bajo del producto"
                    />
                    <p className="text-[9px] text-neutral-500">
                      Usa 0 para avisar solo cuando se agote.
                    </p>
                  </div>
                  </>
                  )}
                </div>

                {/* Panel Derecho: Formulario */}
                <div className="flex min-w-0 flex-1 flex-col gap-5 sm:gap-6">
                  {!editingId && (
                    <fieldset className="space-y-2">
                      <legend className="text-[9px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
                        Tipo de producto
                      </legend>
                      <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/5 bg-neutral-950/40 p-1.5">
                        {[
                          {
                            type: "simple",
                            label: "Producto simple",
                            description: "Se vende tal cual",
                          },
                          {
                            type: "configurable",
                            label: "Producto configurable",
                            description: "Incluye opciones para elegir",
                          },
                        ].map(({ type, label, description }) => {
                          const selected = productType === type;
                          return (
                            <button
                              key={type}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => setProductType(type)}
                              className={`rounded-lg border px-3 py-2.5 text-left transition ${
                                selected
                                  ? "border-violet-400/40 bg-violet-400/10 text-white"
                                  : "border-transparent text-neutral-400 hover:bg-white/[0.04] hover:text-white"
                              }`}
                            >
                              <span className="block text-[11px] font-semibold">
                                {label}
                              </span>
                              <span className="mt-0.5 block text-[9px] text-neutral-500">
                                {description}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </fieldset>
                  )}
                  <div className="border-b border-white/5 pb-3">
                    <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
                      01 · Información principal
                    </p>
                    <p className="mt-1 text-xs text-neutral-500">
                      Nombre, categoría y precio que verá el cliente.
                    </p>
                  </div>
                  {/* Nombre - Premium */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Nombre
                      </label>
                    </div>
                    <div className="relative group">
                      <input
                        type="text"
                        value={formData.name}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            name: formatProductName(e.target.value),
                          })
                        }
                        className="w-full rounded-xl border border-white/10 bg-neutral-800/50 px-4 py-3 text-sm font-medium text-white outline-none transition-colors placeholder:text-neutral-500 focus:border-violet-400/50 focus:bg-neutral-800"
                        placeholder="EJ: BUÑUELO QUESO"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label
                      htmlFor="product-unit"
                      className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400"
                    >
                      Unidad de venta
                    </label>
                    <select
                      id="product-unit"
                      value={formData.unitId}
                      onChange={(event) =>
                        setFormData({
                          ...formData,
                          unitId: event.target.value,
                        })
                      }
                      className="w-full rounded-xl border border-white/10 bg-neutral-800/50 px-3 py-3 text-xs font-medium text-white outline-none transition-colors focus:border-violet-400/50 focus:bg-neutral-800"
                      required
                    >
                      <option value="" disabled>
                        Selecciona una unidad
                      </option>
                      {units.map((unit) => (
                        <option key={unit.id} value={unit.id}>
                          {unit.description
                            ? `${unit.name} · ${unit.description}`
                            : unit.name}
                        </option>
                      ))}
                    </select>
                    <p className="text-[9px] text-neutral-500">
                      El precio y el stock se registran en esta unidad.
                    </p>
                  </div>

                  {/* Precio y Categoría */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-2 min-w-0">
                      <div className="flex items-center gap-2">
                        <label className="truncate text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                          Precio (COP / {selectedUnit?.name || "UNIDAD"})
                        </label>
                      </div>
                      <div className="relative group">
                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-500 font-bold text-sm">
                          $
                        </span>
                        <input
                          type="text"
                          value={
                            formData.price
                              ? parseInt(formData.price).toLocaleString("es-CO")
                              : ""
                          }
                          onChange={(e) => {
                            const valor = e.target.value.replace(/\D/g, "");
                            setFormData({ ...formData, price: valor });
                          }}
                          className="w-full rounded-xl border border-white/10 bg-neutral-800/50 py-3 pl-9 pr-4 text-sm font-medium tabular-nums text-white outline-none transition-colors placeholder:text-neutral-500 focus:border-violet-400/50 focus:bg-neutral-800"
                          placeholder="3000"
                        />
                      </div>
                    </div>
                    <div className="space-y-2 min-w-0">
                      <div className="flex items-center gap-2">
                        <label className="truncate text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                          Categoría
                        </label>
                      </div>
                      <div
                        className="relative"
                        onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget)) {
                            setIsCategoryDropdownOpen(false);
                          }
                        }}
                      >
                        <div className="relative">
                          <Search
                            size={15}
                            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500"
                          />
                          <input
                            type="text"
                            role="combobox"
                            aria-label="Buscar o seleccionar categoría"
                            aria-autocomplete="list"
                            aria-expanded={isCategoryDropdownOpen}
                            aria-controls="product-category-options"
                            value={categorySearch}
                            onFocus={() => setIsCategoryDropdownOpen(true)}
                            onChange={(event) => {
                              const value = event.target.value;
                              const normalizedValue =
                                normalizeProductMatchName(value);
                              const matchedCategory = categoryRecords.find(
                                (category) =>
                                  normalizeProductMatchName(category.name) ===
                                  normalizedValue,
                              );
                              setCategorySearch(value);
                              setIsCategoryDropdownOpen(true);
                              setFormData((current) => ({
                                ...current,
                                categoryId: matchedCategory?.id || "",
                                category: matchedCategory?.name || value,
                              }));
                            }}
                            onKeyDown={(event) => {
                              if (
                                event.key === "Enter" &&
                                isCategoryDropdownOpen &&
                                filteredCategoryRecords.length > 0
                              ) {
                                event.preventDefault();
                                selectProductCategory(
                                  filteredCategoryRecords[0],
                                );
                              }
                              if (event.key === "Escape") {
                                setIsCategoryDropdownOpen(false);
                              }
                            }}
                            placeholder="Escribe para buscar una categoría"
                            className="w-full rounded-xl border border-white/10 bg-neutral-800/50 py-3 pl-9 pr-3 text-xs font-medium text-white outline-none transition-colors placeholder:text-neutral-500 focus:border-violet-400/50 focus:bg-neutral-800"
                          />
                        </div>
                        {isCategoryDropdownOpen && (
                          <div
                            id="product-category-options"
                            role="listbox"
                            className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-white/10 bg-neutral-900 p-1 shadow-xl"
                          >
                            {filteredCategoryRecords.length ? (
                              filteredCategoryRecords.map((category) => (
                                <button
                                  key={category.id}
                                  type="button"
                                  role="option"
                                  aria-selected={
                                    formData.categoryId === category.id
                                  }
                                  onMouseDown={(event) =>
                                    event.preventDefault()
                                  }
                                  onClick={() =>
                                    selectProductCategory(category)
                                  }
                                  className={`w-full rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                                    formData.categoryId === category.id
                                      ? "bg-violet-400/15 text-violet-200"
                                      : "text-neutral-200 hover:bg-white/5"
                                  }`}
                                >
                                  {category.name}
                                </button>
                              ))
                            ) : (
                              <p className="px-3 py-2 text-xs text-neutral-500">
                                No se encontraron categorías.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                      {!quickCategoryOpen ? (
                        <button
                          type="button"
                          onClick={() => setQuickCategoryOpen(true)}
                          className="mt-2 inline-flex items-center gap-1 rounded-md px-1 py-1 text-[10px] font-medium text-violet-300 transition hover:bg-violet-400/10 hover:text-violet-200"
                        >
                          <Plus size={13} />
                          Crear categoría aquí
                        </button>
                      ) : (
                        <div className="mt-2 flex gap-2">
                          <input
                            autoFocus
                            value={quickCategoryName}
                            onChange={(event) =>
                              setQuickCategoryName(event.target.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                handleQuickCategoryCreate();
                              }
                            }}
                            placeholder="Nombre de la categoría"
                            aria-label="Nombre de la nueva categoría"
                            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-neutral-800/70 px-3 py-2 text-xs text-white outline-none transition-colors focus:border-violet-400/50"
                          />
                          <button
                            type="button"
                            disabled={savingQuickCategory}
                            onClick={handleQuickCategoryCreate}
                            className="rounded-lg bg-violet-600 px-3 py-2 text-[10px] font-semibold text-white transition-colors hover:bg-violet-500 disabled:opacity-50"
                          >
                            {savingQuickCategory ? "..." : "Crear"}
                          </button>
                          <button
                            type="button"
                            disabled={savingQuickCategory}
                            onClick={() => {
                              setQuickCategoryOpen(false);
                              setQuickCategoryName("");
                            }}
                            aria-label="Cancelar creación de categoría"
                            className="rounded-lg border border-white/10 px-2 py-2 text-neutral-400 hover:bg-white/5 disabled:opacity-50"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2 min-w-0">
                    <div className="flex items-center gap-2">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Descripción
                      </label>
                    </div>
                    <textarea
                      value={formData.description}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          description: formatSentenceInput(e.target.value),
                        })
                      }
                      className="min-h-24 w-full resize-y rounded-xl border border-white/10 bg-neutral-800/50 px-4 py-3 text-sm font-medium text-white outline-none transition-colors placeholder:text-neutral-500 focus:border-violet-400/50 focus:bg-neutral-800"
                      placeholder="Descripción del producto..."
                    />
                  </div>

                  {inventoryEnabled && (
                  <div className="order-3 space-y-5 border-t border-white/10 pt-5">
                    <div className="border-b border-white/10 pb-4 pt-2">
                      <p className="text-[9px] font-black uppercase tracking-[0.2em] text-emerald-300">
                        03 · Inventario
                      </p>
                      <p className="mt-1 text-xs text-neutral-500">
                        Stock del producto e insumos que consume.
                      </p>
                    </div>

                    <div className="space-y-4 rounded-2xl border border-white/5 bg-neutral-950/30 p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h3 className="text-xs font-bold text-neutral-100">
                            Consumo de insumos
                          </h3>
                          <p className="mt-1 text-[10px] text-neutral-500">
                            Cantidad que se descuenta por cada{" "}
                            {selectedUnit?.name || "unidad"} vendida.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setQuickInventoryForm("category");
                            setQuickInventoryCategoryLocked(false);
                            setQuickInventoryError("");
                          }}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-emerald-300 transition hover:bg-emerald-400/10 hover:text-emerald-200"
                        >
                          <Plus size={13} />
                          Nueva categoría
                        </button>
                      </div>

                      {quickInventoryForm === "category" && (
                        <form
                          onSubmit={
                            quickInventoryForm === "category"
                              ? saveInventoryCategoryQuick
                              : saveInventoryItemQuick
                          }
                          className="space-y-3 rounded-xl bg-neutral-950/50 p-3"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-[10px] font-black uppercase tracking-wide text-white">
                              {quickInventoryForm === "category"
                                ? "Crear categoría de inventario"
                                : "Crear insumo de inventario"}
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setQuickInventoryForm(null);
                                setQuickInventoryCategoryLocked(false);
                                setQuickInventoryError("");
                              }}
                              aria-label="Cancelar creación rápida"
                              className="rounded-md p-1 text-neutral-500 hover:bg-white/10 hover:text-white"
                            >
                              <X size={15} />
                            </button>
                          </div>

                          {quickInventoryForm === "category" ? (
                            <input
                              autoFocus
                              value={quickInventoryCategoryName}
                              onChange={(event) =>
                                setQuickInventoryCategoryName(event.target.value)
                              }
                              placeholder="Nombre de la categoría"
                              maxLength={80}
                              required
                              className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2.5 text-xs text-white outline-none placeholder:text-neutral-600 focus:border-emerald-500/50"
                            />
                          ) : (
                            <div className="grid gap-2 sm:grid-cols-2">
                              <input
                                autoFocus
                                value={quickInventoryItem.name}
                                onChange={(event) =>
                                  setQuickInventoryItem((current) => ({
                                    ...current,
                                    name: event.target.value,
                                  }))
                                }
                                placeholder="Nombre del insumo"
                                maxLength={100}
                                required
                                className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2.5 text-xs text-white outline-none placeholder:text-neutral-600 focus:border-emerald-500/50"
                              />
                              {quickInventoryCategoryLocked ? (
                                <div className="flex min-h-10 items-center rounded-lg bg-neutral-900 px-3 text-xs font-semibold text-neutral-300">
                                  Categoría:{" "}
                                  {inventoryCategories.find(
                                    (category) =>
                                      category.id === quickInventoryItem.categoryId,
                                  )?.name || "Seleccionada"}
                                </div>
                              ) : (
                                <select
                                  value={quickInventoryItem.categoryId}
                                  required
                                  onChange={(event) =>
                                    setQuickInventoryItem((current) => ({
                                      ...current,
                                      categoryId: event.target.value,
                                    }))
                                  }
                                  className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500/50"
                                >
                                  <option value="">Seleccionar categoría</option>
                                  {inventoryCategories.map((category) => (
                                    <option key={category.id} value={category.id}>
                                      {category.name}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <select
                                value={quickInventoryItem.unit}
                                required
                                onChange={(event) =>
                                  setQuickInventoryItem((current) => ({
                                    ...current,
                                    unit: event.target.value,
                                  }))
                                }
                                className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500/50 sm:col-span-2"
                              >
                                <option value="">Seleccionar unidad</option>
                                {units.map((unit) => (
                                  <option key={unit.id} value={unit.name}>
                                    {unit.name}
                                  </option>
                                ))}
                              </select>
                              <label className="flex flex-col gap-1 text-[9px] font-black uppercase tracking-wide text-neutral-500 sm:col-span-2">
                                Stock inicial
                                <input
                                  type="number"
                                  min="0"
                                  step={
                                    units.find(
                                      (unit) =>
                                        unit.name.toUpperCase() ===
                                        quickInventoryItem.unit.toUpperCase(),
                                    )?.allows_fraction
                                      ? "0.001"
                                      : "1"
                                  }
                                  value={quickInventoryItem.stock}
                                  onChange={(event) =>
                                    setQuickInventoryItem((current) => ({
                                      ...current,
                                      stock: event.target.value,
                                    }))
                                  }
                                  required
                                  className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2.5 text-xs font-normal normal-case text-white outline-none focus:border-emerald-500/50"
                                  aria-label="Stock inicial del insumo"
                                />
                              </label>
                            </div>
                          )}

                          {quickInventoryError && (
                            <p role="alert" className="text-[10px] text-amber-300">
                              {quickInventoryError}
                            </p>
                          )}
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setQuickInventoryForm(null);
                                setQuickInventoryCategoryLocked(false);
                                setQuickInventoryError("");
                              }}
                              disabled={savingQuickInventory}
                              className="rounded-lg px-3 py-2 text-[9px] font-bold uppercase text-neutral-400 hover:bg-white/5 disabled:opacity-50"
                            >
                              Cancelar
                            </button>
                            <button
                              type="submit"
                              disabled={savingQuickInventory}
                              className="rounded-lg bg-emerald-600 px-3 py-2 text-[9px] font-black uppercase text-white hover:bg-emerald-500 disabled:cursor-wait disabled:opacity-50"
                            >
                              {savingQuickInventory
                                ? "Guardando..."
                                : quickInventoryForm === "category"
                                  ? "Crear categoría"
                                  : "Crear insumo"}
                            </button>
                          </div>
                        </form>
                      )}

                      <div className="max-h-80 divide-y divide-white/5 overflow-y-auto rounded-xl bg-neutral-950/25 px-2">
                        {inventoryIngredientSections.length === 0 && (
                          <p className="px-4 py-4 text-center text-[10px] text-neutral-500">
                            Aún no hay categorías. Crea una para organizar los insumos.
                          </p>
                        )}
                        {inventoryIngredientSections.map(
                          ({ id: categoryId, name: categoryName, ingredients }) => {
                              const expanded =
                                expandedIngredientCategories.has(categoryId);
                              const selectedCount = ingredients.reduce(
                                (count, ingredient) =>
                                  count +
                                  Number(
                                    selectedIngredientsById.has(ingredient.id),
                                  ),
                                0,
                              );
                              return (
                                <div
                                  key={categoryId}
                                  className="py-1"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedIngredientCategories(
                                        (current) => {
                                          const next = new Set(current);
                                          if (next.has(categoryId))
                                            next.delete(categoryId);
                                          else next.add(categoryId);
                                          return next;
                                        },
                                      )
                                    }
                                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
                                    aria-expanded={expanded}
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <ChevronDown
                                        size={14}
                                        className={`shrink-0 text-neutral-500 transition-transform ${expanded ? "rotate-180" : ""}`}
                                      />
                                      <span className="truncate text-xs font-semibold text-neutral-200">
                                        {categoryName}
                                      </span>
                                    </span>
                                    <span
                                      className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-medium ${
                                        selectedCount > 0
                                          ? "bg-emerald-400/10 text-emerald-300"
                                          : "bg-white/[0.04] text-neutral-500"
                                      }`}
                                    >
                                      {selectedCount > 0
                                        ? `${selectedCount} de ${ingredients.length} seleccionado${selectedCount === 1 ? "" : "s"}`
                                        : `${ingredients.length} insumo${ingredients.length === 1 ? "" : "s"}`}
                                    </span>
                                  </button>
                                  {expanded && (
                                    <div className="space-y-2 px-2 pb-3 pt-1">
                                      <div className="space-y-1.5">
                                        {ingredients.map((ingredient) => {
                                          const selected =
                                            selectedIngredientsById.get(
                                              ingredient.id,
                                            );
                                          return (
                                            <div
                                              key={ingredient.id}
                                              className={`flex items-center gap-3 rounded-lg px-3 py-2.5 ${
                                                selected
                                                  ? "bg-emerald-400/[0.07]"
                                                  : "bg-white/[0.025]"
                                              }`}
                                            >
                                              <input
                                                type="checkbox"
                                                checked={Boolean(selected)}
                                                onChange={() =>
                                                  toggleProductIngredient(
                                                    ingredient.id,
                                                  )
                                                }
                                                className="h-4 w-4 shrink-0 accent-emerald-500"
                                                aria-label={`Descontar insumo ${ingredient.name}`}
                                              />
                                              <div className="min-w-0 flex-1">
                                                <p className="truncate text-xs font-bold text-white">
                                                  {ingredient.name}
                                                </p>
                                                <p className="text-[9px] uppercase tracking-wide text-neutral-500">
                                                  Stock actual: {ingredient.stock}{" "}
                                                  {ingredient.unit}
                                                </p>
                                              </div>
                                              {selected && (
                                                <label className="flex shrink-0 items-center gap-1.5 text-[9px] font-black uppercase text-neutral-500">
                                                  Cant. {ingredient.unit}
                                                  <input
                                                    type="number"
                                                    min="0.001"
                                                    step="0.001"
                                                    value={selected.quantity}
                                                    onChange={(event) =>
                                                      updateProductIngredientQuantity(
                                                        ingredient.id,
                                                        event.target.value,
                                                      )
                                                    }
                                                    className="w-20 rounded-lg border border-white/10 bg-neutral-900 px-2 py-1.5 text-center text-xs font-bold text-white outline-none focus:border-emerald-500/50"
                                                    aria-label={`Consumo de ${ingredient.name} por cada ${selectedUnit?.name || "unidad"} vendida, en ${ingredient.unit}`}
                                                  />
                                                </label>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                      <div className="mt-2 flex justify-end">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setQuickInventoryForm("item");
                                            setQuickInventoryCategoryLocked(true);
                                            setQuickInventoryError("");
                                            setQuickInventoryItem((current) => ({
                                              ...current,
                                              name: "",
                                              stock: "",
                                              categoryId,
                                              unit:
                                                current.unit ||
                                                units.find(
                                                  (unit) =>
                                                    unit.name.toUpperCase() ===
                                                    "UNIDAD",
                                                )?.name ||
                                                units[0]?.name ||
                                                "",
                                            }));
                                          }}
                                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-emerald-300 transition hover:bg-emerald-400/10 hover:text-emerald-200"
                                        >
                                          <Plus size={13} />
                                          Crear insumo aquí
                                        </button>
                                      </div>
                                      {renderQuickInventoryItemForm(
                                        categoryId,
                                        categoryName,
                                      )}
                                        </div>
                                      )}
                                    </div>
                              );
                          },
                        )}
                      </div>

                    </div>
                  </div>
                  )}

                  {/* Opciones y variaciones del producto */}
                  {productType === "configurable" && (
                    <div className="order-2 space-y-5 border-t border-white/10 pt-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10  pb-4 pt-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <label className="text-[9px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
                            02 · Variables del producto
                          </label>
                        </div>
                        <p className="mt-1 text-[10px] text-neutral-500">
                          Opciones que el cliente podrá elegir al comprar.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => addOptionGroup()}
                        className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[10px] font-semibold text-violet-300 transition-colors hover:bg-violet-400/10 hover:text-violet-200"
                      >
                        <Plus size={13} />
                        Agregar variable
                      </button>
                    </div>

                    {optionsLoading ? (
                      <div className="flex items-center justify-center gap-2 rounded-xl bg-white/[0.03] px-3 py-5">
                        {[0, 1, 2].map((dot) => (
                          <span
                            key={dot}
                            className="h-2 w-2 animate-pulse rounded-full bg-violet-400"
                            style={{ animationDelay: `${dot * 150}ms` }}
                          />
                        ))}
                      </div>
                    ) : optionGroups.length === 0 ? (
                      <div className="rounded-xl bg-white/[0.025] px-4 py-5 text-center">
                        <p className="text-[11px] font-semibold text-neutral-300">
                          Este producto no tiene opciones todavía.
                        </p>
                        <p className="mt-1 text-[10px] text-neutral-600">
                          Agrega un grupo para crear variaciones seleccionables.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {optionGroups.map((group, groupIndex) => (
                          <div
                            key={group.id}
                            className="overflow-hidden rounded-xl border border-white/5 bg-neutral-950/30"
                          >
                            <div className="flex items-center gap-2 px-3 transition-colors hover:bg-white/[0.03] sm:px-4">
                              <button
                                type="button"
                                onClick={() => toggleOptionGroup(group.id)}
                                className="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 text-left transition-colors"
                                aria-expanded={expandedOptionGroups.has(
                                  group.id,
                                )}
                              >
                                <span className="flex min-w-0 items-start gap-2">
                                  <ChevronRight
                                    size={15}
                                    className={`mt-0.5 shrink-0 text-neutral-500 transition-transform ${
                                      expandedOptionGroups.has(group.id)
                                        ? "rotate-90"
                                        : ""
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span className="min-w-0">
                                    <span className="block truncate text-xs font-semibold text-neutral-100">
                                      {group.name || `Grupo ${groupIndex + 1}`}
                                    </span>
                                    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-neutral-500">
                                      <span>
                                        {group.items.length}{" "}
                                        {group.items.length === 1
                                          ? "opción"
                                          : "opciones"}
                                      </span>
                                      <span aria-hidden="true">·</span>
                                      <span>
                                        {group.is_required
                                          ? "Obligatorio"
                                          : "Opcional"}
                                      </span>
                                      <span aria-hidden="true">·</span>
                                      <span>
                                        {group.selection_type === "multiple"
                                          ? "Varias opciones"
                                          : "Una opción"}
                                      </span>
                                    </span>
                                  </span>
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  confirmRemoveOptionGroup(group.id, group.name)
                                }
                                className="shrink-0 rounded-lg p-2 text-neutral-500 transition-colors hover:bg-red-500/10 hover:text-red-300"
                                aria-label={`Eliminar grupo ${group.name || groupIndex + 1}`}
                                title="Quitar grupo"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>

                            {expandedOptionGroups.has(group.id) && (
                              <div className="border-t border-white/5 bg-white/[0.01] p-3 sm:p-4">
                                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px] sm:items-center">
                                  <div className="space-y-1.5">
                                    <OptionFieldLabel
                                      title="Nombre del grupo"
                                      description="Categoría que reúne las alternativas que el cliente debe elegir."
                                      example="Tamaño: Pequeña, Mediana y Grande."
                                    >
                                      Grupo {groupIndex + 1}
                                    </OptionFieldLabel>
                                    <input
                                      value={group.name}
                                      onChange={(event) =>
                                        updateOptionGroup(group.id, {
                                          name: formatSentenceInput(
                                            event.target.value,
                                          ),
                                        })
                                      }
                                      placeholder="Ej: Tipo de leche"
                                      className="w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2.5 text-xs font-medium text-white outline-none transition-colors focus:border-violet-400/50"
                                    />
                                  </div>
                                  <div className="inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-wide text-neutral-400 transition-colors justify-self-end">
                                    <span>
                                      <span className="flex items-center gap-1">
                                        Obligatorio
                                        <FieldHelp
                                          title="Grupo obligatorio"
                                          description="El cliente debe elegir una alternativa de este grupo antes de agregar el producto."
                                          example="Debe escoger un tamaño de pizza."
                                        />
                                      </span>
                                    </span>
                                    <button
                                      type="button"
                                      role="switch"
                                      aria-label="Grupo obligatorio"
                                      aria-checked={group.is_required}
                                      onClick={() =>
                                        updateRequiredOptionGroup(group)
                                      }
                                      className={`relative inline-flex h-6 w-10 items-center rounded-full transition-all sm:h-7 sm:w-12 ${
                                        group.is_required
                                          ? "bg-violet-500 shadow-violet-500/50"
                                          : "bg-neutral-700"
                                      }`}
                                    >
                                      <span
                                        aria-hidden="true"
                                        className={`inline-block h-4 w-4 rounded-full bg-white shadow-md transition-transform sm:h-5 sm:w-5 ${
                                          group.is_required
                                            ? "translate-x-5 sm:translate-x-6"
                                            : "translate-x-0.5 sm:translate-x-1"
                                        }`}
                                      />
                                    </button>
                                  </div>
                                </div>

                                <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px] sm:items-start">
                                  <div>
                                    <OptionFieldLabel
                                      title="Descripción del grupo"
                                      description="Instrucción breve que verá el cliente para entender qué debe elegir."
                                      example="Elige el tamaño de tu pizza."
                                    >
                                      Descripción
                                    </OptionFieldLabel>
                                    <input
                                      value={group.description}
                                      onChange={(event) =>
                                        updateOptionGroup(group.id, {
                                          description: formatSentenceInput(
                                            event.target.value,
                                          ),
                                        })
                                      }
                                      placeholder="Descripción del grupo (opcional)"
                                      className="h-9 w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2 text-[11px] text-white outline-none transition-colors focus:border-violet-400/50"
                                    />
                                  </div>
                                  <div className="space-y-1.5">
                                    <OptionFieldLabel
                                      title="Tipo de selección"
                                      description="Indica si el cliente puede elegir una sola alternativa o combinar varias."
                                      example="Una opción para tamaño; varias para sabores."
                                    >
                                      Selección
                                    </OptionFieldLabel>
                                    <select
                                      value={group.selection_type}
                                      onChange={(event) =>
                                        updateOptionGroup(group.id, {
                                          selection_type: event.target.value,
                                          max_selections:
                                            event.target.value === "multiple"
                                              ? group.max_selections
                                              : null,
                                          min_selections:
                                            event.target.value === "multiple"
                                              ? group.min_selections
                                              : Math.min(
                                                  1,
                                                  Number(
                                                    group.min_selections,
                                                  ) || 0,
                                                ),
                                        })
                                      }
                                      className="h-9 w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2 text-[11px] text-white outline-none transition-colors focus:border-violet-400/50"
                                    >
                                      <option value="single">Una opción</option>
                                      <option value="multiple">
                                        Varias opciones
                                      </option>
                                    </select>
                                    {group.selection_type === "multiple" && (
                                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                                        <label className="space-y-1 text-[9px] text-neutral-500">
                                          <OptionFieldLabel
                                            title="Mínimo de opciones"
                                            description="Cantidad mínima de alternativas que el cliente debe seleccionar."
                                            example="2 para exigir que elija dos sabores."
                                          >
                                            Mínimo de opciones
                                          </OptionFieldLabel>
                                          <input
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={group.min_selections ?? 0}
                                            onChange={(event) => {
                                              const minimum = Math.max(
                                                0,
                                                Math.floor(
                                                  Number(event.target.value) ||
                                                    0,
                                                ),
                                              );
                                              updateOptionGroup(group.id, {
                                                min_selections: minimum,
                                                is_required: minimum > 0,
                                              });
                                            }}
                                            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2 text-[11px] text-white outline-none focus:border-violet-400/50"
                                          />
                                        </label>
                                        <label className="space-y-1 text-[9px] text-neutral-500">
                                          <OptionFieldLabel
                                            title="Máximo de opciones"
                                            description="Límite de alternativas que el cliente puede seleccionar. Vacío significa sin límite."
                                            example="2 para permitir hasta dos sabores."
                                          >
                                            Máximo de opciones (vacío = sin límite)
                                          </OptionFieldLabel>
                                          <input
                                            type="number"
                                            min={Math.max(
                                              1,
                                              Number(group.min_selections) || 1,
                                            )}
                                            step="1"
                                            inputMode="numeric"
                                            value={group.max_selections ?? ""}
                                            onChange={(event) => {
                                              const maximum = event.target.value
                                                ? Math.max(
                                                    1,
                                                    Math.floor(
                                                      Number(
                                                        event.target.value,
                                                      ),
                                                    ),
                                                  )
                                                : null;
                                              updateOptionGroup(group.id, {
                                                max_selections: maximum,
                                                min_selections:
                                                  maximum === null
                                                    ? group.min_selections
                                                    : Math.min(
                                                        Number(
                                                          group.min_selections,
                                                        ) || 0,
                                                        maximum,
                                                      ),
                                              });
                                            }}
                                            placeholder="Sin límite"
                                            className="h-9 w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2 text-[11px] text-white outline-none focus:border-violet-400/50"
                                          />
                                        </label>
                                      </div>
                                    )}
                                    </div>
                                </div>

                                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                  <label className="space-y-1 text-[9px] text-neutral-500">
                                    <OptionFieldLabel
                                      title="Cómo calcular el precio"
                                      description="Define si se suman los precios adicionales o se cobra solo el más alto."
                                      example="Mitad y mitad: cobrar el sabor con mayor precio."
                                    >
                                      Cómo calcular el precio
                                    </OptionFieldLabel>
                                    <select
                                      value={group.price_mode || "sum"}
                                      onChange={(event) =>
                                        updateOptionGroup(group.id, {
                                          price_mode: event.target.value,
                                        })
                                      }
                                      className="h-9 w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2 text-[11px] text-white outline-none focus:border-violet-400/50"
                                    >
                                      <option value="sum">
                                        Sumar los precios elegidos
                                      </option>
                                      <option value="highest">
                                        Cobrar solo el precio más alto
                                      </option>
                                    </select>
                                  </label>
                                  <label className="space-y-1 text-[9px] text-neutral-500">
                                    <OptionFieldLabel
                                      title="Tope de precio"
                                      description="Máximo que se cobrará por los extras si se suman. No aplica cuando se cobra solo el más caro."
                                      example="Si los extras suman $8.000 y el tope es $6.000, se cobran $6.000."
                                    >
                                      Tope de precio (solo al sumar extras)
                                    </OptionFieldLabel>
                                    <input
                                      type="number"
                                      min="0"
                                      step="1"
                                      value={group.max_extra_price ?? ""}
                                      disabled={
                                        group.price_mode === "highest"
                                      }
                                      onChange={(event) =>
                                        updateOptionGroup(group.id, {
                                          max_extra_price: event.target.value,
                                        })
                                      }
                                      placeholder={
                                        group.price_mode === "highest"
                                          ? "No aplica"
                                          : "Sin tope"
                                      }
                                      className="h-9 w-full rounded-lg border border-white/10 bg-neutral-800/60 px-3 py-2 text-[11px] text-white outline-none focus:border-violet-400/50 disabled:cursor-not-allowed disabled:opacity-50"
                                    />
                                  </label>
                                </div>

                                <div className="mt-4 space-y-2 border-t border-white/5 pt-3">
                                  {group.items.map((item, itemIndex) => (
                                    <div
                                      key={item.id}
                                      className="space-y-2"
                                    >
                                      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_162px_32px] sm:items-start">
                                      <div className="min-w-0">
                                        <OptionFieldLabel
                                          title="Nombre de la opción"
                                          description="Nombre concreto de esta alternativa, que verá el cliente."
                                          example="Pequeña, Pepperoni o Pollo."
                                        >
                                          Opción
                                        </OptionFieldLabel>
                                        <input
                                          value={item.nombre}
                                          onChange={(event) =>
                                            updateOptionItem(
                                              group.id,
                                              item.id,
                                              {
                                                nombre: formatSentenceInput(
                                                  event.target.value,
                                                ),
                                              },
                                            )
                                          }
                                          placeholder={`Opción ${itemIndex + 1}`}
                                          className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2 text-[11px] font-semibold text-white outline-none focus:border-violet-500/50"
                                        />
                                      </div>
                                      <div>
                                        <OptionFieldLabel
                                          title="Precio adicional"
                                          description="Monto que se suma al precio base si el cliente elige esta alternativa."
                                          example="$2.000 adicionales por escoger un tamaño grande."
                                        >
                                          Precio extra
                                        </OptionFieldLabel>
                                        <div className="relative">
                                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-neutral-500">
                                            $
                                          </span>
                                          <input
                                            type="text"
                                            inputMode="numeric"
                                            value={
                                              item.precio_extra === ""
                                                ? ""
                                                : Number(
                                                    item.precio_extra || 0,
                                                  ).toLocaleString("es-CO")
                                            }
                                            onChange={(event) =>
                                              updateOptionItem(
                                                group.id,
                                                item.id,
                                                {
                                                  precio_extra:
                                                    event.target.value.replace(
                                                      /\D/g,
                                                      "",
                                                    ),
                                                },
                                              )
                                            }
                                            placeholder="0"
                                            className="w-full rounded-lg border border-white/10 bg-neutral-900 py-2 pl-7 pr-3 text-[11px] font-semibold text-white outline-none focus:border-violet-500/50"
                                          />
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          removeOptionItem(group.id, item.id)
                                        }
                                        className="justify-self-end rounded-lg p-2 text-neutral-500 hover:bg-red-500/10 hover:text-red-300"
                                        aria-label={`Eliminar opción ${item.nombre || itemIndex + 1}`}
                                      >
                                        <X size={14} />
                                      </button>
                                      </div>
                                      {(item.childGroups || []).map(
                                        (childGroup) =>
                                          renderDependentGroupEditor(
                                            childGroup,
                                          ),
                                      )}
                                      {!(item.childGroups || []).length && (
                                        <div>
                                          <div className="flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                addOptionGroup(item.id)
                                              }
                                              className="text-[9px] font-semibold text-violet-300 hover:text-violet-200"
                                            >
                                              + Agregar grupo dependiente
                                            </button>
                                            <FieldHelp
                                              title="Grupo dependiente"
                                              description="Añade otro grupo de opciones que solo aparecerá si el cliente elige esta alternativa."
                                              example="Al elegir Pequeña, mostrar los sabores disponibles para ese tamaño."
                                            />
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                  <button
                                    type="button"
                                    onClick={() => addOptionItem(group.id)}
                                    className="flex items-center gap-1.5 rounded-lg px-1 py-2 text-[9px] font-black uppercase tracking-wide text-violet-300 hover:text-violet-200"
                                  >
                                    <Plus size={13} />
                                    Agregar opción
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  )}
                </div>
              </div>

              {/* Footer Premium - Responsive */}
              <div className="flex flex-shrink-0 flex-wrap justify-end gap-2 border-t border-white/5 bg-neutral-900/95 px-4 py-3 sm:gap-3 sm:px-6 md:px-8">
                <button
                  onClick={handleSaveProduct}
                  disabled={
                    savingProduct ||
                    optionsLoading ||
                    !hasProductFormChanges
                  }
                  aria-busy={savingProduct}
                  className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-[10px] font-bold text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40 sm:px-5"
                >
                  {savingProduct ? (
                    <LoaderCircle
                      size={16}
                      className="animate-spin sm:h-4 sm:w-4"
                      aria-hidden="true"
                    />
                  ) : (
                    <Save size={16} className="sm:w-4 sm:h-4" />
                  )}
                  <span>{savingProduct ? "Guardando..." : "Guardar"}</span>
                </button>
                <button
                  onClick={closeProductModal}
                  className="rounded-lg border border-white/10 px-4 py-2.5 text-[10px] font-semibold text-neutral-300 transition-colors hover:bg-white/5 sm:px-5"
                >
                  <span className="hidden sm:inline">Cancelar</span>
                  <span className="sm:hidden">Cerrar</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {(isModalOpen || (imageEditor && directImageProductId)) && (
          <ImageCropEditor
            key={imageEditor?.url || "product-image-editor-closed"}
            imageEditor={imageEditor}
            onConfirm={applyProductImageCrop}
            onClose={() => {
              setImageEditor(null);
              setImageEditorError("");
              setDirectImageProductId(null);
            }}
            saving={savingProduct || savingCardImage}
            error={imageEditorError}
            confirmLabel="Usar imagen"
          />
        )}

        {/* MODAL CONFIRMACIÓN ELIMINAR PRODUCTO */}
        {deleteConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-xl">
            <div className="bg-neutral-900 border border-red-500/30 w-full max-w-md rounded-3xl p-8 shadow-2xl">
              <div className="flex items-center gap-3 mb-6">
                <AlertTriangle className="text-red-500" size={28} />
                <h3 className="text-2xl font-black uppercase tracking-tight">
                  Eliminar Producto
                </h3>
              </div>

              <p className="text-sm text-neutral-400 mb-8">
                Esta acción eliminará permanentemente el producto y su imagen
                de Supabase si ningún otro registro la utiliza. No se puede
                deshacer.
              </p>

              <div className="flex gap-3">
                <button
                  onClick={() => handleDeleteProduct(deleteConfirm)}
                  className="flex-1 bg-red-500 py-3 rounded-xl font-black uppercase text-[10px] tracking-[0.2em] hover:bg-red-600 transition-all"
                >
                  Eliminar producto
                </button>
                <button
                  onClick={() => setDeleteConfirm(null)}
                  className="flex-1 bg-neutral-800 py-3 rounded-xl font-black uppercase text-[10px] tracking-[0.2em] border border-white/10 hover:border-white/20 transition-all"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL CONFIRMACIÓN ARCHIVAR MASIVO */}
        {bulkDeleteConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-xl">
            <div className="bg-neutral-900 border border-red-500/30 w-full max-w-md rounded-3xl p-8 shadow-2xl">
              <div className="flex items-center gap-3 mb-6">
                <AlertTriangle className="text-red-500" size={28} />
                <h3 className="text-2xl font-black uppercase tracking-tight">
                  Archivar Productos
                </h3>
              </div>

              <p className="text-sm text-neutral-400 mb-8">
                ¿Estás seguro de que deseas archivar {selectedProducts.size}{" "}
                producto{selectedProducts.size !== 1 ? "s" : ""}? Podrás
                recuperarlos desde el filtro de archivados.
              </p>

              <div className="flex gap-3">
                <button
                  onClick={handleBulkDelete}
                  className="flex-1 bg-red-500 py-3 rounded-xl font-black uppercase text-[10px] tracking-[0.2em] hover:bg-red-600 transition-all"
                >
                  Archivar
                </button>
                <button
                  onClick={() => setBulkDeleteConfirm(false)}
                  className="flex-1 bg-neutral-800 py-3 rounded-xl font-black uppercase text-[10px] tracking-[0.2em] border border-white/10 hover:border-white/20 transition-all"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        )}

        {bulkPermanentDeleteConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-xl">
            <div className="bg-neutral-900 border border-red-500/30 w-full max-w-md rounded-3xl p-8 shadow-2xl">
              <div className="flex items-center gap-3 mb-6">
                <AlertTriangle className="text-red-500" size={28} />
                <h3 className="text-2xl font-black uppercase tracking-tight">
                  Eliminar Productos
                </h3>
              </div>

              <p className="text-sm text-neutral-400 mb-8">
                Esta acción es permanente para {selectedProducts.size} producto
                {selectedProducts.size !== 1 ? "s" : ""}. Los productos con
                pedidos asociados no podrán eliminarse.
              </p>

              <div className="flex gap-3">
                <button
                  onClick={handleBulkPermanentDelete}
                  className="flex-1 bg-red-500 py-3 rounded-xl font-black uppercase text-[10px] tracking-[0.2em] hover:bg-red-600 transition-all"
                >
                  Eliminar
                </button>
                <button
                  onClick={() => setBulkPermanentDeleteConfirm(false)}
                  className="flex-1 bg-neutral-800 py-3 rounded-xl font-black uppercase text-[10px] tracking-[0.2em] border border-white/10 hover:border-white/20 transition-all"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        )}

        {spreadsheetResult && (
          <div className="fixed inset-0 z-[70] bg-neutral-950">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="product-spreadsheet-title"
              className="flex h-full w-full flex-col overflow-hidden bg-neutral-950"
            >
              <div className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 px-4 py-3 sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-400/10 text-emerald-300 sm:flex">
                    <FileSpreadsheet size={19} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-emerald-300">
                      <FileSpreadsheet size={16} className="sm:hidden" />
                      <h2
                        id="product-spreadsheet-title"
                        className="truncate text-base font-black sm:text-lg"
                      >
                        {spreadsheetResult.source === "catalog"
                          ? "Editar catálogo de productos"
                          : "Revisar carga de productos"}
                      </h2>
                    </div>
                    <p className="truncate text-[11px] text-neutral-500 sm:text-xs">
                      {spreadsheetResult.fileName}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSpreadsheetResult(null)}
                  disabled={isImportingProducts}
                  aria-label="Cerrar carga masiva"
                  className="shrink-0 rounded-lg p-2 text-neutral-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="flex min-h-0 flex-1">
                <aside className="flex w-44 shrink-0 flex-col border-r border-white/10 bg-white/[0.015] sm:w-56 xl:w-64">
                  <div className="border-b border-white/[0.06] p-3 sm:p-4">
                    <p className="text-[10px] font-black uppercase tracking-wider text-neutral-400">
                      Categorías
                    </p>
                    <p className="mt-1 text-[10px] text-neutral-600">
                      Filtra el catálogo rápidamente
                    </p>
                  </div>
                  <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2 sm:p-3" aria-label="Filtrar por categoría">
                    <button
                      type="button"
                      onClick={() => setSpreadsheetCategoryFilter("todas")}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        spreadsheetCategoryFilter === "todas"
                          ? "bg-violet-500/15 font-bold text-violet-200"
                          : "text-neutral-400 hover:bg-white/5 hover:text-white"
                      }`}
                    >
                      <span className="truncate">Todas</span>
                      <span className="text-[10px] text-neutral-500">
                        {spreadsheetResult.products.length}
                      </span>
                    </button>
                    {spreadsheetCategoryOptions.map((category) => {
                      const count = spreadsheetResult.products.filter(
                        (product) => product.categoryName === category,
                      ).length;
                      const editingCategory =
                        spreadsheetCategoryEdit?.category === category;
                      return (
                        <div
                          key={category}
                          className={`flex w-full items-center gap-1 rounded-lg px-1 ${
                            spreadsheetCategoryFilter === category
                              ? "bg-violet-500/15"
                              : "hover:bg-white/5"
                          }`}
                        >
                          {editingCategory ? (
                            <>
                              <input
                                autoFocus
                                value={spreadsheetCategoryEdit.draft}
                                disabled={
                                  isImportingProducts ||
                                  Boolean(spreadsheetResult.outcome)
                                }
                                onChange={(event) =>
                                  setSpreadsheetCategoryEdit((current) => ({
                                    ...current,
                                    draft: event.target.value,
                                  }))
                                }
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    renameSpreadsheetCategory(
                                      category,
                                      spreadsheetCategoryEdit.draft,
                                    );
                                  }
                                  if (event.key === "Escape") {
                                    setSpreadsheetCategoryEdit(null);
                                  }
                                }}
                                aria-label={`Nuevo nombre para ${category}`}
                                className="min-w-0 flex-1 rounded-md border border-violet-500/40 bg-neutral-900 px-2 py-1.5 text-[10px] text-white outline-none"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  renameSpreadsheetCategory(
                                    category,
                                    spreadsheetCategoryEdit.draft,
                                  )
                                }
                                disabled={
                                  isImportingProducts ||
                                  Boolean(spreadsheetResult.outcome)
                                }
                                aria-label={`Guardar nombre de categoría ${category}`}
                                className="rounded-md p-1.5 text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40"
                              >
                                <Save size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => setSpreadsheetCategoryEdit(null)}
                                disabled={isImportingProducts}
                                aria-label="Cancelar cambio de nombre"
                                className="rounded-md p-1.5 text-neutral-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
                              >
                                <X size={13} />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setSpreadsheetCategoryFilter(category)
                                }
                                className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-1.5 py-2 text-left text-xs transition-colors ${
                                  spreadsheetCategoryFilter === category
                                    ? "font-bold text-violet-200"
                                    : "text-neutral-400 hover:text-white"
                                }`}
                                title={category}
                              >
                                <span className="truncate">{category}</span>
                                <span className="shrink-0 text-[10px] text-neutral-500">
                                  {count}
                                </span>
                              </button>
                              {count > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSpreadsheetCategoryEdit({
                                      category,
                                      draft: category,
                                    })
                                  }
                                  disabled={
                                    isImportingProducts ||
                                    Boolean(spreadsheetResult.outcome)
                                  }
                                  aria-label={`Editar nombre de categoría ${category}`}
                                  title="Renombrar categoría solo en esta carga"
                                  className="shrink-0 rounded-md p-1.5 text-neutral-500 hover:bg-white/10 hover:text-violet-200 disabled:opacity-40"
                                >
                                  <Edit3 size={12} />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                    {spreadsheetResult.products.some(
                      (product) => !String(product.categoryName || "").trim(),
                    ) && (
                      <button
                        type="button"
                        onClick={() =>
                          setSpreadsheetCategoryFilter("__sin_categoria__")
                        }
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                          spreadsheetCategoryFilter === "__sin_categoria__"
                            ? "bg-violet-500/15 font-bold text-violet-200"
                            : "text-neutral-400 hover:bg-white/5 hover:text-white"
                        }`}
                      >
                        <span className="truncate">Sin categoría</span>
                        <span className="text-[10px] text-neutral-500">
                          {
                            spreadsheetResult.products.filter(
                              (product) =>
                                !String(product.categoryName || "").trim(),
                            ).length
                          }
                        </span>
                      </button>
                    )}
                  </nav>
                </aside>

                <div className="flex min-w-0 flex-1 flex-col">
                  {spreadsheetResult.parsing ? (
                    <div className="flex flex-1 items-center justify-center gap-3 text-sm text-neutral-400">
                      <LoaderCircle
                        size={18}
                        className="animate-spin text-violet-400"
                      />
                      Revisando el archivo y sus opciones...
                    </div>
                  ) : (
                    <>
                      <div className="shrink-0 space-y-3 border-b border-white/[0.06] p-3 sm:p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-bold text-white">
                              {spreadsheetFilteredProducts.length} de{" "}
                              {spreadsheetResult.products.length} productos
                            </p>
                            <p className="text-[10px] text-neutral-500">
                              Edita nombre, precio, categoría e imagen antes de guardar.
                            </p>
                          </div>
                          <input
                            type="search"
                            value={spreadsheetSearchQuery}
                            onChange={(event) =>
                              setSpreadsheetSearchQuery(event.target.value)
                            }
                            placeholder="Buscar producto..."
                            aria-label="Buscar producto en la carga"
                            className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2 text-xs text-white outline-none placeholder:text-neutral-600 focus:border-violet-500/50 sm:w-64"
                          />
                        </div>

                        {(spreadsheetResult.errors.length > 0 ||
                          spreadsheetEditErrors.length > 0) && (
                          <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-3">
                            <p className="mb-1 flex items-center gap-2 text-xs font-bold text-rose-300">
                              <AlertTriangle size={14} />
                              Hay problemas que debes corregir antes de importar
                            </p>
                            <ul className="max-h-24 space-y-1 overflow-y-auto pl-5 text-[10px] text-rose-200/80">
                              {[...spreadsheetResult.errors, ...spreadsheetEditErrors]
                                .slice(0, 30)
                                .map((error, index) => (
                                  <li key={`${index}-${error}`} className="list-disc">
                                    {error}
                                  </li>
                                ))}
                            </ul>
                          </div>
                        )}

                        {spreadsheetResult.similarProducts?.length > 0 && (
                          <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
                            <p className="flex items-center gap-2 text-xs font-bold text-amber-200">
                              <AlertTriangle size={14} />
                              Hay {spreadsheetResult.similarProducts.length} nombre(s) parecido(s) en tu catálogo
                            </p>
                            <p className="mt-1 text-[10px] text-amber-100/75">
                              Revisa que no sean productos existentes que deban actualizarse.
                            </p>
                            <label className="mt-2 flex cursor-pointer items-start gap-2 text-[10px] text-amber-100">
                              <input
                                type="checkbox"
                                checked={similarProductsConfirmed}
                                onChange={(event) =>
                                  setSimilarProductsConfirmed(event.target.checked)
                                }
                                className="mt-0.5 accent-amber-400"
                              />
                              <span>
                                Confirmo que los nombres parecidos deben agregarse como productos nuevos.
                              </span>
                            </label>
                          </div>
                        )}

                        {!inventoryEnabled && (
                          <p className="text-[10px] text-neutral-500">
                            El stock de la plantilla se omitirá porque el inventario no está habilitado para este negocio.
                          </p>
                        )}
                        {spreadsheetResult.outcome && (
                          <p
                            role="status"
                            className={`rounded-lg border p-3 text-xs ${
                              spreadsheetResult.outcomeStatus === "success"
                                ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-200"
                                : "border-amber-500/20 bg-amber-500/5 text-amber-200"
                            }`}
                          >
                            {spreadsheetResult.outcome}
                          </p>
                        )}
                      </div>

                      <div className="min-h-0 flex-1 overflow-auto">
                        <table className="w-full min-w-[980px] border-collapse text-left">
                          <thead className="sticky top-0 z-10 bg-neutral-900 shadow-sm shadow-black/30">
                            <tr className="border-b border-white/10 text-[9px] font-black uppercase tracking-wider text-neutral-500">
                              <th className="w-16 px-3 py-3">Imagen</th>
                              <th className="min-w-56 px-3 py-3">Producto</th>
                              <th className="w-36 px-3 py-3">Precio</th>
                              <th className="w-48 px-3 py-3">Categoría</th>
                              <th className="min-w-64 px-3 py-3">URL de imagen</th>
                              <th className="w-32 px-3 py-3">Unidad / opciones</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.05]">
                            {spreadsheetFilteredProducts.map(({ product, index }) => {
                              const similarMatch =
                                spreadsheetResult.similarProducts?.find(
                                  (match) => match.importedName === product.name,
                                );
                              const optionCount = product.optionGroups.reduce(
                                (count, group) =>
                                  count +
                                  1 +
                                  group.items.reduce(
                                    (itemCount, item) =>
                                      itemCount +
                                      (item.childGroups?.length || 0),
                                    0,
                                  ),
                                0,
                              );
                              const editingDisabled =
                                isImportingProducts || Boolean(spreadsheetResult.outcome);
                              return (
                                <tr
                                  key={`${product.id || product.name}-${index}`}
                                  className="align-middle transition-colors hover:bg-white/[0.025]"
                                >
                                  <td className="px-3 py-2">
                                    <div className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-neutral-900">
                                      {product.imageUrl ? (
                                        <img
                                          src={product.imageUrl}
                                          alt=""
                                          loading="lazy"
                                          onError={(event) => {
                                            event.currentTarget.onerror = null;
                                            event.currentTarget.src = defaultImg;
                                          }}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <ImageIcon
                                          size={17}
                                          className="text-neutral-600"
                                          aria-hidden="true"
                                        />
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2">
                                    <input
                                      value={product.name}
                                      onChange={(event) =>
                                        updateSpreadsheetProduct(
                                          index,
                                          "name",
                                          event.target.value,
                                        )
                                      }
                                      disabled={editingDisabled}
                                      aria-label={`Nombre del producto ${product.name}`}
                                      className="w-full rounded-md border border-white/10 bg-neutral-900 px-2.5 py-2 text-xs font-semibold text-white outline-none focus:border-violet-500/50 disabled:opacity-60"
                                    />
                                    {similarMatch && (
                                      <p className="mt-1 truncate text-[9px] text-amber-300" title={`Se parece a ${similarMatch.existingName}`}>
                                        Se parece a: {similarMatch.existingName}
                                      </p>
                                    )}
                                  </td>
                                  <td className="px-3 py-2">
                                    <div className="flex items-center rounded-md border border-white/10 bg-neutral-900 focus-within:border-violet-500/50">
                                      <span className="pl-2.5 text-[10px] text-neutral-500">$</span>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={product.price ?? ""}
                                        onChange={(event) =>
                                          updateSpreadsheetProduct(
                                            index,
                                            "price",
                                            event.target.value,
                                          )
                                        }
                                        disabled={editingDisabled}
                                        aria-label={`Precio de ${product.name}`}
                                        className="w-full min-w-0 bg-transparent px-2 py-2 text-xs font-bold text-emerald-300 outline-none disabled:opacity-60"
                                      />
                                    </div>
                                  </td>
                                  <td className="px-3 py-2">
                                    <select
                                      value={product.categoryName || ""}
                                      onChange={(event) =>
                                        updateSpreadsheetProduct(
                                          index,
                                          "categoryName",
                                          event.target.value,
                                        )
                                      }
                                      disabled={editingDisabled}
                                      aria-label={`Categoría de ${product.name}`}
                                      className="w-full rounded-md border border-white/10 bg-neutral-900 px-2.5 py-2 text-xs text-white outline-none focus:border-violet-500/50 disabled:opacity-60"
                                    >
                                      <option value="">Selecciona categoría</option>
                                      {spreadsheetCategoryOptions.map((category) => (
                                        <option key={category} value={category}>
                                          {category}
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                  <td className="px-3 py-2">
                                    <input
                                      type="url"
                                      value={product.imageUrl || ""}
                                      onChange={(event) =>
                                        updateSpreadsheetProduct(
                                          index,
                                          "imageUrl",
                                          event.target.value,
                                        )
                                      }
                                      disabled={editingDisabled}
                                      placeholder="https://..."
                                      aria-label={`URL de imagen de ${product.name}`}
                                      className="w-full rounded-md border border-white/10 bg-neutral-900 px-2.5 py-2 text-[10px] text-neutral-200 outline-none placeholder:text-neutral-600 focus:border-violet-500/50 disabled:opacity-60"
                                    />
                                    <p className="mt-1 text-[9px] text-neutral-600">
                                      Vacío = quitar imagen
                                    </p>
                                  </td>
                                  <td className="px-3 py-2 text-[10px] text-neutral-400">
                                    <span>{product.unit?.name || "Sin unidad"}</span>
                                    {optionCount > 0 && (
                                      <span className="mt-1 block text-neutral-600">
                                        {optionCount} grupo(s) de opciones
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                            {spreadsheetFilteredProducts.length === 0 && (
                              <tr>
                                <td
                                  colSpan={6}
                                  className="px-4 py-12 text-center text-xs text-neutral-500"
                                >
                                  No hay productos que coincidan con el filtro.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-neutral-950 px-4 py-3 sm:px-6">
                <p className="text-[10px] text-neutral-500">
                  {spreadsheetResult.source === "catalog"
                    ? `${spreadsheetResult.editedProductIds?.size || 0} productos modificados`
                    : `${spreadsheetResult.products.length} productos en esta carga`}
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setSpreadsheetResult(null)}
                    disabled={isImportingProducts}
                    className="rounded-lg border border-white/10 px-4 py-2 text-xs font-bold text-neutral-300 hover:bg-white/5 disabled:opacity-40"
                  >
                    {spreadsheetResult.outcome ? "Cerrar" : "Cancelar"}
                  </button>
                  {!spreadsheetResult.outcome && (
                  <button
                    type="button"
                    onClick={handleImportProducts}
                    disabled={
                      spreadsheetResult.parsing ||
                      spreadsheetResult.errors.length > 0 ||
                      spreadsheetEditErrors.length > 0 ||
                      (spreadsheetResult.source === "catalog"
                        ? !spreadsheetResult.editedProductIds?.size
                        : spreadsheetResult.products.length === 0) ||
                      (spreadsheetResult.similarProducts?.length > 0 &&
                        !similarProductsConfirmed) ||
                      isImportingProducts
                    }
                    className="flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2 text-xs font-black text-white hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {isImportingProducts && (
                      <LoaderCircle size={14} className="animate-spin" />
                    )}
                    {spreadsheetResult.similarProducts?.length > 0 &&
                    !similarProductsConfirmed
                      ? "Confirma los nombres para continuar"
                      : spreadsheetResult.source === "catalog"
                        ? "Guardar cambios"
                        : "Agregar o actualizar productos"}
                  </button>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

export default Productos;
