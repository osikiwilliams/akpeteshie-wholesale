/* =====================================================================
   OSIKI AKPETESHIE WHOLESALE MANAGEMENT SYSTEM — app.js
   Plain JavaScript + Supabase. Security is enforced by the database
   (Row Level Security + secure functions); this file only shows what
   the database allows the signed-in user to see.
   ===================================================================== */
"use strict";

/* =====================================================================
   1. SUPABASE CONFIGURATION
   Replace the two values below with your own project's values
   (Supabase dashboard → Project Settings → API).
   Only the PUBLIC anon / publishable key belongs here.
   NEVER put the service_role / secret key in this file.
   ===================================================================== */
const SUPABASE_URL = "https://yzwvodwrmhqvvawftpmq.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_kOO5FJnOzwdHC6PVNk0E4g_TpNJph2R";

/* Business settings */
const DEFAULT_GALLONS_PER_DRUM = 60;      // pre-filled when adding a product (editable per product)
const BUSINESS_TIMEZONE = "Africa/Accra"; // Ghana time is always UTC+0 (no daylight saving)
const BUSINESS_UTC_OFFSET = "+00:00";
const SALES_HISTORY_LIMIT = 1000;         // most rows shown at once in Sales History
const RECENT_SALES_COUNT = 8;

const isSupabaseLibraryLoaded = typeof window.supabase !== "undefined" && typeof window.supabase.createClient === "function";
const isSupabaseConfigured =
  /^https?:\/\//.test(SUPABASE_URL) &&
  !SUPABASE_URL.includes("YOUR-PROJECT") &&
  !SUPABASE_ANON_KEY.startsWith("YOUR-");

const supabaseClient = isSupabaseLibraryLoaded && isSupabaseConfigured
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

/* Everything the app has loaded lives in one object */
const appState = {
  currentUser: null,
  currentProfile: null,
  currentStore: null,      // employee's assigned store
  stores: [],
  products: [],
  dailyTotals: [],         // rows from the daily_store_sales view
  recentSales: [],
  salesHistory: [],
  employees: [],
  invites: [],
  currentView: "dashboard-view",
  isSavingSale: false,
  lastSaleProductId: null, // used to show drums in the "insufficient stock" message
};

/* =====================================================================
   2. UI HELPERS
   ===================================================================== */
function getElement(id) {
  const element = document.getElementById(id);
  if (!element) {
    console.error(`Missing HTML element: #${id}`);
  }
  return element;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function sumBy(rows, getValue) {
  return rows.reduce((total, row) => total + Number(getValue(row) || 0), 0);
}

function formatNumber(value, maxDecimals = 2) {
  return Number(value || 0).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

function formatMoney(amount) {
  return `GH₵${formatNumber(amount, 2)}`;
}

function formatGallons(gallons) {
  const amount = roundTo(gallons || 0, 2);
  return `${formatNumber(amount)} ${amount === 1 ? "gallon" : "gallons"}`;
}

function formatDrums(drums) {
  const amount = roundTo(drums || 0, 2);
  return `${formatNumber(amount)} ${amount === 1 ? "drum" : "drums"}`;
}

/* products.quantity is stored in gallons; stock is shown in drums */
function getGallonsPerDrum(product) {
  const gallonsPerDrum = Number(product.gallons_per_drum);
  return gallonsPerDrum > 0 ? gallonsPerDrum : DEFAULT_GALLONS_PER_DRUM;
}

function getProductDrums(product) {
  return Number(product.quantity || 0) / getGallonsPerDrum(product);
}

function formatProductStock(product) {
  return `${formatDrums(getProductDrums(product))} (${formatGallons(product.quantity)})`;
}

/* Dates are always shown in Ghana time so they never shift */
function formatDate(isoString) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: BUSINESS_TIMEZONE,
  }).format(new Date(isoString));
}

function formatTime(isoString) {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TIMEZONE,
  }).format(new Date(isoString));
}

function formatDayLabel(dateString) {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short", day: "numeric", month: "short", timeZone: BUSINESS_TIMEZONE,
  }).format(new Date(`${dateString}T12:00:00${BUSINESS_UTC_OFFSET}`));
}

/* Today's date in Ghana as "YYYY-MM-DD" */
function getTodayDateString() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const getPart = (type) => parts.find((part) => part.type === type).value;
  return `${getPart("year")}-${getPart("month")}-${getPart("day")}`;
}

function addDaysToDateString(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/* The first moment of a Ghana calendar day, for database filters */
function getDayStartTimestamp(dateString) {
  return `${dateString}T00:00:00${BUSINESS_UTC_OFFSET}`;
}

function showToast(message, type = "success") {
  const container = getElement("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), type === "error" ? 7000 : 4500);
}

let loadingCount = 0;
function showLoading(text = "Loading...") {
  loadingCount += 1;
  getElement("loading-text").textContent = text;
  getElement("loading-overlay").hidden = false;
}

function hideLoading() {
  loadingCount = Math.max(0, loadingCount - 1);
  if (loadingCount === 0) {
    getElement("loading-overlay").hidden = true;
  }
}

function setButtonLoading(button, isLoading, loadingText = "Saving...") {
  if (!button) return;
  if (isLoading) {
    if (!button.dataset.originalText) {
      button.dataset.originalText = button.textContent;
    }
    button.textContent = loadingText;
    button.disabled = true;
    button.classList.add("is-loading");
  } else {
    if (button.dataset.originalText) {
      button.textContent = button.dataset.originalText;
      delete button.dataset.originalText;
    }
    button.disabled = false;
    button.classList.remove("is-loading");
  }
}

function showFormError(elementId, message) {
  const element = getElement(elementId);
  element.textContent = message;
  element.hidden = false;
}

function clearFormError(elementId) {
  const element = getElement(elementId);
  element.textContent = "";
  element.hidden = true;
}

function clearInvalidFields(form) {
  form.querySelectorAll("[aria-invalid]").forEach((field) => field.removeAttribute("aria-invalid"));
}

function markInvalid(field) {
  if (!field) return;
  field.setAttribute("aria-invalid", "true");
  field.focus();
}

function emptyRow(columnCount, message) {
  return `<tr><td class="empty-cell" colspan="${columnCount}"><p class="empty-state">${escapeHtml(message)}</p></td></tr>`;
}

/* Turns database / network errors into messages a person can act on */
function friendlyError(error, fallback = "Something went wrong. Please try again.") {
  if (!error) return fallback;
  console.error(error);
  const message = String(error.message || error);
  const details = String(error.details || "");

  if (/Failed to fetch|NetworkError|Load failed|network/i.test(message)) {
    return "Network error. Check your internet connection and try again.";
  }
  if (message.includes("INSUFFICIENT_STOCK")) {
    const product = appState.products.find((item) => item.id === appState.lastSaleProductId);
    const drumsText = product ? ` (${formatDrums(Number(details) / getGallonsPerDrum(product))})` : "";
    return `Insufficient stock.\nOnly ${formatGallons(Number(details))}${drumsText} are available.`;
  }
  if (message.includes("NOT_AUTHORIZED")) return "You do not have permission to do that.";
  if (message.includes("STORE_INACTIVE")) return "This store is deactivated. Sales cannot be recorded for it.";
  if (message.includes("PRODUCT_NOT_IN_STORE")) return "This product does not belong to the selected store.";
  if (message.includes("PRODUCT_NOT_FOUND")) return "That product no longer exists.";
  if (message.includes("INVALID_QUANTITY")) return "Quantity must be greater than zero.";
  if (message.includes("INVALID_PRICE")) return "Selling price must be greater than zero.";
  if (message.includes("CUSTOMER_REQUIRED")) return "Customer / bar name is required.";
  if (message.includes("EMPLOYEE_DATE_LOCKED")) return "Employees can only record sales for today.";
  if (message.includes("FUTURE_DATE")) return "Sale date cannot be in the future.";
  if (message.includes("CANNOT_CHANGE_OWN_OWNER_ACCOUNT")) return "You cannot remove owner access from your own account.";
  if (message.includes("EMAIL_ALREADY_REGISTERED") || /already registered/i.test(message)) {
    return "An account with this email already exists. Find it in the Team list to change its store.";
  }
  if (/Signups not allowed/i.test(message)) {
    return "New sign-ups are turned off in Supabase. The store assignment was saved: create this user in the Supabase dashboard (Authentication → Users → Add user) and they will be assigned automatically.";
  }
  if (/rate limit/i.test(message)) {
    return "Too many accounts were created in a short time. Wait a while, or turn off email confirmation in Supabase (see setup guide).";
  }
  if (/Password should be/i.test(message)) return "The password is too weak. Use at least 8 characters.";
  if (/JWT expired|session/i.test(message) && /expired|missing/i.test(message)) {
    return "Your session has expired. Please sign in again.";
  }
  if (error.code === "23505") return "This record already exists.";
  if (error.code === "23503") return "This record is linked to other records and cannot be removed.";
  if (error.code === "23514") return "Some values are not allowed. Check the numbers and try again.";
  if (error.code === "42501" || /row-level security|permission denied/i.test(message)) {
    return "You do not have permission to do that.";
  }
  return fallback;
}

/* ---------- Modal (confirmations and edit forms) ---------- */
let modalConfirmHandler = null;

function openModal({ title, bodyHtml, confirmText = "Confirm", confirmVariant = "primary", onConfirm }) {
  getElement("modal-title").textContent = title;
  getElement("modal-body").innerHTML = bodyHtml;
  clearFormError("modal-error");
  const confirmButton = getElement("modal-confirm");
  confirmButton.textContent = confirmText;
  confirmButton.className = `btn btn-${confirmVariant}`;
  confirmButton.disabled = false;
  modalConfirmHandler = onConfirm;
  getElement("modal").hidden = false;
  const firstInput = getElement("modal-body").querySelector("input, select");
  (firstInput || confirmButton).focus();
}

function closeModal() {
  getElement("modal").hidden = true;
  getElement("modal-body").innerHTML = "";
  modalConfirmHandler = null;
}

async function handleModalConfirm() {
  if (!modalConfirmHandler) {
    closeModal();
    return;
  }
  const confirmButton = getElement("modal-confirm");
  clearFormError("modal-error");
  setButtonLoading(confirmButton, true, "Saving...");
  try {
    const shouldClose = await modalConfirmHandler();
    if (shouldClose !== false) closeModal();
  } catch (error) {
    showFormError("modal-error", friendlyError(error));
  } finally {
    setButtonLoading(confirmButton, false);
  }
}

/* ---------- Roles ---------- */
function isOwner() {
  return appState.currentProfile?.role === "owner";
}

function applyRoleVisibility() {
  const role = appState.currentProfile.role;
  document.querySelectorAll("[data-roles]").forEach((element) => {
    element.hidden = !element.dataset.roles.split(" ").includes(role);
  });
  getElement("nav-products-label").textContent = role === "owner" ? "Products / Stock" : "My Stock";
}

function getStoreName(storeId) {
  const store = appState.stores.find((item) => item.id === storeId);
  return store ? store.location : "Unknown store";
}

function isStoreActive(storeId) {
  const store = appState.stores.find((item) => item.id === storeId);
  return Boolean(store && store.is_active);
}

function sortStores(stores) {
  return [...stores].sort((a, b) => {
    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
    return a.location.localeCompare(b.location);
  });
}

/* LOW STOCK when drums are at or below the threshold, OUT OF STOCK at zero */
function getStockStatus(product) {
  const quantity = Number(product.quantity || 0);
  if (quantity <= 0) return { code: "out", label: "OUT OF STOCK", badge: "badge-danger" };
  if (getProductDrums(product) <= Number(product.low_stock_threshold || 0)) {
    return { code: "low", label: "LOW STOCK", badge: "badge-warning" };
  }
  return { code: "in", label: "IN STOCK", badge: "badge-good" };
}

/* =====================================================================
   3. AUTHENTICATION
   ===================================================================== */
async function loginUser(event) {
  event.preventDefault();
  clearFormError("login-error");
  const form = getElement("login-form");
  clearInvalidFields(form);

  const emailInput = getElement("login-email");
  const passwordInput = getElement("login-password");
  const email = emailInput.value.trim().toLowerCase();
  const password = passwordInput.value;

  if (!email) {
    showFormError("login-error", "Email is required.");
    markInvalid(emailInput);
    return;
  }
  if (!password) {
    showFormError("login-error", "Password is required.");
    markInvalid(passwordInput);
    return;
  }

  const loginButton = getElement("login-button");
  setButtonLoading(loginButton, true, "Signing in...");
  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) {
      if (/Invalid login credentials/i.test(error.message)) {
        showFormError("login-error", "Incorrect email or password.");
      } else if (/Email not confirmed/i.test(error.message)) {
        showFormError("login-error", "This email has not been confirmed yet. Open the confirmation email, then sign in.");
      } else {
        showFormError("login-error", friendlyError(error, "Sign in failed. Please try again."));
      }
      return;
    }
    passwordInput.value = "";
    await startSession(data.user);
  } catch (error) {
    showFormError("login-error", friendlyError(error, "Sign in failed. Please try again."));
  } finally {
    setButtonLoading(loginButton, false);
  }
}

/* Reads the profile from the database. The role and store come from
   the database, never from anything the browser could change. */
async function loadCurrentProfile(userId) {
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id, email, role, store_id, is_active, created_at")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function startSession(user) {
  showLoading("Loading...");
  try {
    const profile = await loadCurrentProfile(user.id);
    const hasAccess = profile && profile.is_active && (profile.role === "owner" || profile.store_id);
    if (!hasAccess) {
      await supabaseClient.auth.signOut();
      showLoginScreen("Your account is disabled or not yet assigned to a store. Please contact the owner.");
      return;
    }

    appState.currentUser = user;
    appState.currentProfile = profile;

    getElement("sidebar-user-email").textContent = profile.email;
    getElement("sidebar-user-role").textContent = profile.role === "owner" ? "Owner" : "Employee";
    applyRoleVisibility();
    showAppShell();
    await loadAllData();
    showView("dashboard-view");
  } catch (error) {
    showLoginScreen(friendlyError(error, "Could not load your account. Please try again."));
  } finally {
    hideLoading();
  }
}

async function logoutUser() {
  const logoutButton = getElement("logout-button");
  setButtonLoading(logoutButton, true, "Signing out...");
  resetAppState();
  try {
    const { error } = await supabaseClient.auth.signOut();
    if (error) throw error;
    showLoginScreen();
  } catch (error) {
    showLoginScreen("You were signed out on this device, but the server could not be reached.");
    console.error(error);
  } finally {
    setButtonLoading(logoutButton, false);
  }
}

function resetAppState() {
  appState.currentUser = null;
  appState.currentProfile = null;
  appState.currentStore = null;
  appState.stores = [];
  appState.products = [];
  appState.dailyTotals = [];
  appState.recentSales = [];
  appState.salesHistory = [];
  appState.employees = [];
  appState.invites = [];
  appState.isSavingSale = false;
}

function showLoginScreen(message = "") {
  closeModal();
  closeSidebar();
  getElement("app-shell").hidden = true;
  getElement("login-screen").hidden = false;
  if (message) {
    showFormError("login-error", message);
  } else {
    clearFormError("login-error");
  }
}

function showAppShell() {
  getElement("login-screen").hidden = true;
  getElement("app-shell").hidden = false;
}

/* =====================================================================
   4. NAVIGATION
   ===================================================================== */
function showView(viewId) {
  const view = getElement(viewId);
  if (!view || !appState.currentProfile) return;

  // Owner-only pages are never opened for employees (the database blocks the data anyway)
  const allowedRoles = view.dataset.viewRoles.split(" ");
  if (!allowedRoles.includes(appState.currentProfile.role)) {
    showToast("You do not have access to that page.", "error");
    return;
  }

  document.querySelectorAll(".view").forEach((section) => { section.hidden = section.id !== viewId; });
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("is-active", link.dataset.view === viewId);
  });

  const title = viewId === "products-view" && !isOwner() ? "My Stock" : view.dataset.title;
  getElement("page-title").textContent = title;
  getElement("page-subtitle").textContent = isOwner()
    ? "All stores"
    : (appState.currentStore ? appState.currentStore.location : "");
  document.title = `${title} · Osiki Akpeteshie Wholesale`;
  appState.currentView = viewId;

  if (viewId === "sale-view") updateSaleSummary();
  closeSidebar();
  window.scrollTo({ top: 0 });
}

function openSidebar() {
  getElement("sidebar").classList.add("is-open");
  getElement("sidebar-backdrop").hidden = false;
  getElement("menu-button").setAttribute("aria-expanded", "true");
}

function closeSidebar() {
  getElement("sidebar").classList.remove("is-open");
  getElement("sidebar-backdrop").hidden = true;
  getElement("menu-button").setAttribute("aria-expanded", "false");
}

/* =====================================================================
   5. DATA LOADING
   ===================================================================== */
/* Supabase returns at most 1000 rows per request, so read in pages */
async function fetchAllRows(buildQuery) {
  const pageSize = 1000;
  const allRows = [];
  let from = 0;
  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    allRows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return allRows;
}

async function loadAllData() {
  try {
    await loadStores();
    await loadProducts();
    if (isOwner()) await loadEmployees();
    await Promise.all([loadDashboard(), loadSalesHistory()]);
    populateAllSelects();
    renderStores();
    renderProducts();
    renderEmployees();
    renderSettings();
    resetSaleDateField();
    updateSaleSummary();
  } catch (error) {
    showToast(friendlyError(error, "Some information could not be loaded. Press Refresh to try again."), "error");
  }
}

async function refreshEverything() {
  const refreshButton = getElement("refresh-button");
  setButtonLoading(refreshButton, true, "Refreshing...");
  showLoading("Loading...");
  try {
    await loadAllData();
    showToast("Information updated.");
  } finally {
    hideLoading();
    setButtonLoading(refreshButton, false);
  }
}

/* RLS returns every store for the owner, and only the assigned store for an employee */
async function loadStores() {
  const stores = await fetchAllRows(() =>
    supabaseClient.from("stores").select("id, location, is_active, created_at").order("location"));
  appState.stores = sortStores(stores);
  appState.currentStore = isOwner()
    ? null
    : appState.stores.find((store) => store.id === appState.currentProfile.store_id) || null;
}

async function loadProducts() {
  const products = await fetchAllRows(() =>
    supabaseClient
      .from("products")
      .select("id, store_id, product_name, quantity, gallons_per_drum, low_stock_threshold, created_at")
      .order("product_name"));
  appState.products = products.sort((a, b) =>
    getStoreName(a.store_id).localeCompare(getStoreName(b.store_id)) || a.product_name.localeCompare(b.product_name));
}

/* Daily totals per store, grouped by Ghana date inside the database */
async function loadDailyTotals() {
  appState.dailyTotals = await fetchAllRows(() =>
    supabaseClient
      .from("daily_store_sales")
      .select("store_id, sale_day, sales_count, quantity_sold, revenue")
      .order("sale_day", { ascending: false }));
}

async function loadRecentSales() {
  const { data, error } = await supabaseClient
    .from("sales")
    .select("id, store_id, product_id, quantity, selling_price, total_amount, customer_name, created_at, stores(location), products(product_name)")
    .order("created_at", { ascending: false })
    .limit(RECENT_SALES_COUNT);
  if (error) throw error;
  appState.recentSales = data;
}

/* =====================================================================
   6. DASHBOARD
   ===================================================================== */
async function loadDashboard() {
  await Promise.all([loadDailyTotals(), loadRecentSales()]);
  renderDashboard();
}

function getRelevantProducts() {
  // The owner's totals count active stores only; an employee sees their own store
  return isOwner()
    ? appState.products.filter((product) => isStoreActive(product.store_id))
    : appState.products;
}

function getStoreStatus(store, storeProducts) {
  if (!store.is_active) return { label: "INACTIVE", badge: "badge-neutral" };
  if (storeProducts.length === 0) return { label: "NO PRODUCTS", badge: "badge-neutral" };
  const statuses = storeProducts.map(getStockStatus);
  if (statuses.every((status) => status.code === "out")) return { label: "OUT OF STOCK", badge: "badge-danger" };
  if (statuses.some((status) => status.code !== "in")) return { label: "LOW STOCK", badge: "badge-warning" };
  return { label: "GOOD", badge: "badge-good" };
}

function renderDashboard() {
  const today = getTodayDateString();
  const relevantProducts = getRelevantProducts();
  const todayRows = appState.dailyTotals.filter((row) => row.sale_day === today);

  const totalDrums = sumBy(relevantProducts, getProductDrums);
  const totalGallons = sumBy(relevantProducts, (product) => product.quantity);
  const gallonsSoldToday = sumBy(todayRows, (row) => row.quantity_sold);
  const revenueToday = sumBy(todayRows, (row) => row.revenue);
  const salesCountToday = sumBy(todayRows, (row) => row.sales_count);
  const lowStockProducts = relevantProducts.filter((product) => getStockStatus(product).code !== "in");
  const activeStoreCount = appState.stores.filter((store) => store.is_active).length;

  // Summary cards
  getElement("stat-total-stores").textContent = formatNumber(activeStoreCount);
  getElement("stat-total-stores-note").textContent =
    `active · ${appState.stores.length - activeStoreCount} inactive`;
  getElement("stat-total-stock").textContent = formatNumber(roundTo(totalDrums, 2));
  getElement("stat-total-stock-note").textContent = `drums · ${formatGallons(totalGallons)}`;
  getElement("stat-sold-today").textContent = formatNumber(gallonsSoldToday);
  getElement("stat-revenue-today").textContent = formatMoney(revenueToday);
  getElement("stat-sales-today-count").textContent = `${formatNumber(salesCountToday)} ${salesCountToday === 1 ? "sale" : "sales"}`;
  getElement("stat-low-stock").textContent = formatNumber(lowStockProducts.length);

  // Employee banner
  const banner = getElement("employee-store-banner");
  banner.hidden = isOwner();
  if (!isOwner() && appState.currentStore) {
    getElement("employee-store-name").textContent = appState.currentStore.is_active
      ? appState.currentStore.location
      : `${appState.currentStore.location} (inactive)`;
  }
  getElement("store-performance-title").textContent = isOwner() ? "Store performance" : "My store today";

  // Store performance cards
  const performanceList = getElement("store-performance-list");
  if (appState.stores.length === 0) {
    performanceList.innerHTML = `<p class="empty-state">${isOwner() ? "No stores yet. Add your first store on the Stores page." : "Your store could not be found."}</p>`;
  } else {
    performanceList.innerHTML = appState.stores.map((store) => {
      const storeProducts = appState.products.filter((product) => product.store_id === store.id);
      const storeToday = todayRows.filter((row) => row.store_id === store.id);
      const status = getStoreStatus(store, storeProducts);
      return `
        <article class="store-card ${store.is_active ? "" : "store-card--inactive"}">
          <div class="store-card-head">
            <p class="store-card-name">${escapeHtml(store.location)}</p>
            <span class="badge ${status.badge}">${status.label}</span>
          </div>
          <dl>
            <div><dt>Stock</dt><dd>${formatDrums(sumBy(storeProducts, getProductDrums))}</dd></div>
            <div><dt>Sold today</dt><dd>${formatGallons(sumBy(storeToday, (row) => row.quantity_sold))}</dd></div>
            <div><dt>Revenue today</dt><dd>${formatMoney(sumBy(storeToday, (row) => row.revenue))}</dd></div>
          </dl>
        </article>`;
    }).join("");
  }

  // Low-stock list
  const lowStockList = getElement("low-stock-list");
  lowStockList.innerHTML = lowStockProducts.length === 0
    ? `<p class="empty-state">All products are above their low-stock level.</p>`
    : lowStockProducts.map((product) => {
      const status = getStockStatus(product);
      return `
        <div class="low-stock-item">
          <div>
            <strong>${escapeHtml(product.product_name)}</strong>
            <span class="cell-sub">${escapeHtml(getStoreName(product.store_id))} · ${formatProductStock(product)} · warn at ${formatDrums(product.low_stock_threshold)}</span>
          </div>
          <span class="badge ${status.badge}">${status.label}</span>
        </div>`;
    }).join("");

  // Revenue by date (last 7 Ghana days)
  const dateRows = [];
  for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
    const day = addDaysToDateString(today, -dayOffset);
    const rows = appState.dailyTotals.filter((row) => row.sale_day === day);
    dateRows.push(`
      <tr>
        <td data-label="Date">${dayOffset === 0 ? "Today" : escapeHtml(formatDayLabel(day))}</td>
        <td class="num" data-label="Gallons sold">${formatGallons(sumBy(rows, (row) => row.quantity_sold))}</td>
        <td class="num" data-label="Sales">${formatNumber(sumBy(rows, (row) => row.sales_count))}</td>
        <td class="num cell-strong" data-label="Revenue">${formatMoney(sumBy(rows, (row) => row.revenue))}</td>
      </tr>`);
  }
  getElement("revenue-by-date-body").innerHTML = dateRows.join("");

  // Revenue by store (all time, owner only)
  if (isOwner()) {
    const storeRows = appState.stores.map((store) => {
      const rows = appState.dailyTotals.filter((row) => row.store_id === store.id);
      return { store, quantity: sumBy(rows, (row) => row.quantity_sold), revenue: sumBy(rows, (row) => row.revenue) };
    }).sort((a, b) => b.revenue - a.revenue);
    getElement("revenue-by-store-body").innerHTML = storeRows.length === 0
      ? emptyRow(3, "No stores yet.")
      : storeRows.map((row) => `
        <tr>
          <td data-label="Store">${escapeHtml(row.store.location)}${row.store.is_active ? "" : ' <span class="badge badge-neutral">Inactive</span>'}</td>
          <td class="num" data-label="Gallons sold">${formatGallons(row.quantity)}</td>
          <td class="num cell-strong" data-label="Revenue">${formatMoney(row.revenue)}</td>
        </tr>`).join("");
    getElement("revenue-total-quantity").textContent = formatGallons(sumBy(appState.dailyTotals, (row) => row.quantity_sold));
    getElement("revenue-total-all").textContent = formatMoney(sumBy(appState.dailyTotals, (row) => row.revenue));
  }

  // Recent sales
  getElement("recent-sales-body").innerHTML = appState.recentSales.length === 0
    ? emptyRow(6, "No sales recorded yet.")
    : appState.recentSales.map((sale) => `
      <tr>
        <td data-label="Date">${escapeHtml(formatDate(sale.created_at))}<span class="cell-sub">${escapeHtml(formatTime(sale.created_at))}</span></td>
        <td data-label="Store">${escapeHtml(sale.stores?.location || getStoreName(sale.store_id))}</td>
        <td data-label="Product">${escapeHtml(sale.products?.product_name || "")}</td>
        <td data-label="Customer / Bar">${escapeHtml(sale.customer_name)}</td>
        <td class="num" data-label="Gallons">${formatGallons(sale.quantity)}</td>
        <td class="num cell-strong" data-label="Total">${formatMoney(sale.total_amount)}</td>
      </tr>`).join("");
}

/* =====================================================================
   7. STORES (owner only — the database rejects anyone else)
   ===================================================================== */
function isDuplicateStoreName(location, ignoreStoreId = null) {
  const normalised = location.trim().toLowerCase();
  return appState.stores.some((store) => store.id !== ignoreStoreId && store.location.trim().toLowerCase() === normalised);
}

async function addStore(event) {
  event.preventDefault();
  clearFormError("add-store-error");
  const form = getElement("add-store-form");
  clearInvalidFields(form);
  const locationInput = getElement("store-location");
  const location = locationInput.value.trim();

  if (!location) {
    showFormError("add-store-error", "Store location is required.");
    markInvalid(locationInput);
    return;
  }
  if (isDuplicateStoreName(location)) {
    showFormError("add-store-error", "A store with this location already exists.");
    markInvalid(locationInput);
    return;
  }

  const button = getElement("add-store-button");
  setButtonLoading(button, true, "Adding store...");
  try {
    const { error } = await supabaseClient.from("stores").insert({ location });
    if (error) throw error;
    form.reset();
    await refreshStoresAndProducts();
    showToast(`Store "${location}" added.`);
  } catch (error) {
    showFormError("add-store-error", friendlyError(error, "The store could not be added."));
  } finally {
    setButtonLoading(button, false);
  }
}

function openEditStoreModal(storeId) {
  const store = appState.stores.find((item) => item.id === storeId);
  if (!store) return;
  openModal({
    title: "Edit store",
    confirmText: "Save changes",
    bodyHtml: `
      <div class="field">
        <label for="modal-store-location">Store location</label>
        <input id="modal-store-location" type="text" maxlength="80" value="${escapeHtml(store.location)}">
      </div>`,
    onConfirm: () => updateStore(storeId),
  });
}

async function updateStore(storeId) {
  const locationInput = getElement("modal-store-location");
  const location = locationInput.value.trim();
  if (!location) {
    showFormError("modal-error", "Store location is required.");
    markInvalid(locationInput);
    return false;
  }
  if (isDuplicateStoreName(location, storeId)) {
    showFormError("modal-error", "A store with this location already exists.");
    markInvalid(locationInput);
    return false;
  }
  const { error } = await supabaseClient.from("stores").update({ location }).eq("id", storeId);
  if (error) throw error;
  await refreshStoresAndProducts();
  showToast("Store updated.");
  return true;
}

function deactivateStore(storeId) {
  const store = appState.stores.find((item) => item.id === storeId);
  if (!store) return;
  openModal({
    title: `Deactivate ${store.location}?`,
    confirmText: "Deactivate store",
    confirmVariant: "danger",
    bodyHtml: `
      <p>Are you sure you want to deactivate this store?</p>
      <p>Historical sales will be preserved. No new sales can be recorded for this store until you reactivate it.</p>`,
    onConfirm: async () => {
      const { error } = await supabaseClient.from("stores").update({ is_active: false }).eq("id", storeId);
      if (error) throw error;
      await refreshStoresAndProducts();
      showToast(`${store.location} has been deactivated.`, "warning");
      return true;
    },
  });
}

async function reactivateStore(storeId) {
  const store = appState.stores.find((item) => item.id === storeId);
  if (!store) return;
  showLoading("Saving...");
  try {
    const { error } = await supabaseClient.from("stores").update({ is_active: true }).eq("id", storeId);
    if (error) throw error;
    await refreshStoresAndProducts();
    showToast(`${store.location} is active again.`);
  } catch (error) {
    showToast(friendlyError(error, "The store could not be reactivated."), "error");
  } finally {
    hideLoading();
  }
}

async function refreshStoresAndProducts() {
  await loadStores();
  await loadProducts();
  if (isOwner()) await loadEmployees();
  populateAllSelects();
  renderStores();
  renderProducts();
  renderEmployees();
  renderDashboard();
  updateSaleSummary();
}

function renderStores() {
  if (!isOwner()) return;
  const searchText = getElement("store-search").value.trim().toLowerCase();
  const stores = appState.stores.filter((store) => store.location.toLowerCase().includes(searchText));
  const tableBody = getElement("stores-table-body");

  if (stores.length === 0) {
    tableBody.innerHTML = emptyRow(6, appState.stores.length === 0 ? "No stores yet. Add your first store." : "No stores match your search.");
    return;
  }

  tableBody.innerHTML = stores.map((store) => {
    const storeProducts = appState.products.filter((product) => product.store_id === store.id);
    const actionButtons = store.is_active
      ? `<button type="button" class="btn btn-ghost" data-action="edit-store" data-id="${store.id}">Edit</button>
         <button type="button" class="btn btn-ghost btn-ghost-danger" data-action="deactivate-store" data-id="${store.id}">Deactivate</button>`
      : `<button type="button" class="btn btn-ghost" data-action="edit-store" data-id="${store.id}">Edit</button>
         <button type="button" class="btn btn-ghost" data-action="reactivate-store" data-id="${store.id}">Reactivate</button>`;
    return `
      <tr>
        <td class="cell-strong" data-label="Location">${escapeHtml(store.location)}</td>
        <td class="num" data-label="Stock">${formatDrums(sumBy(storeProducts, getProductDrums))}</td>
        <td class="num" data-label="Products">${storeProducts.length}</td>
        <td data-label="Status"><span class="badge ${store.is_active ? "badge-good" : "badge-neutral"}">${store.is_active ? "Active" : "Inactive"}</span></td>
        <td data-label="Created">${escapeHtml(formatDate(store.created_at))}</td>
        <td data-label="Actions"><div class="row-actions">${actionButtons}</div></td>
      </tr>`;
  }).join("");
}

/* =====================================================================
   8. PRODUCTS AND STOCK
   ===================================================================== */
function readNumber(input) {
  const rawValue = input.value.trim();
  return { rawValue, number: rawValue === "" ? NaN : Number(rawValue) };
}

async function addProduct(event) {
  event.preventDefault();
  clearFormError("add-product-error");
  const form = getElement("add-product-form");
  clearInvalidFields(form);

  const storeSelect = getElement("product-store");
  const nameInput = getElement("product-name");
  const quantityInput = getElement("product-quantity");
  const gallonsPerDrumInput = getElement("product-gallons-per-drum");
  const thresholdInput = getElement("product-threshold");

  const storeId = storeSelect.value;
  const productName = nameInput.value.trim();
  const startingDrums = readNumber(quantityInput);
  const gallonsPerDrum = readNumber(gallonsPerDrumInput);
  const threshold = readNumber(thresholdInput);

  if (!storeId) { showFormError("add-product-error", "Please choose a store."); markInvalid(storeSelect); return; }
  if (!productName) { showFormError("add-product-error", "Product name is required."); markInvalid(nameInput); return; }
  if (Number.isNaN(startingDrums.number) || startingDrums.number < 0) {
    showFormError("add-product-error", "Starting stock must be zero or more drums."); markInvalid(quantityInput); return;
  }
  if (Number.isNaN(gallonsPerDrum.number) || gallonsPerDrum.number <= 0) {
    showFormError("add-product-error", "Gallons per drum must be greater than zero."); markInvalid(gallonsPerDrumInput); return;
  }
  if (Number.isNaN(threshold.number) || threshold.number < 0) {
    showFormError("add-product-error", "Low-stock threshold must be zero or more drums."); markInvalid(thresholdInput); return;
  }
  const alreadyExists = appState.products.some((product) =>
    product.store_id === storeId && product.product_name.trim().toLowerCase() === productName.toLowerCase());
  if (alreadyExists) {
    showFormError("add-product-error", "This store already has a product with that name. Use Add stock instead.");
    markInvalid(nameInput);
    return;
  }

  const button = getElement("add-product-button");
  setButtonLoading(button, true, "Adding product...");
  try {
    const { error } = await supabaseClient.from("products").insert({
      store_id: storeId,
      product_name: productName,
      quantity: roundTo(startingDrums.number * gallonsPerDrum.number, 2), // stored in gallons
      gallons_per_drum: roundTo(gallonsPerDrum.number, 2),
      low_stock_threshold: roundTo(threshold.number, 2),
    });
    if (error) throw error;
    quantityInput.value = "0";
    await refreshStoresAndProducts();
    showToast(`${productName} added to ${getStoreName(storeId)}.`);
  } catch (error) {
    showFormError("add-product-error", friendlyError(error, "The product could not be added."));
  } finally {
    setButtonLoading(button, false);
  }
}

async function addStock(event) {
  event.preventDefault();
  clearFormError("add-stock-error");
  const form = getElement("add-stock-form");
  clearInvalidFields(form);

  const storeSelect = getElement("stock-store");
  const productSelect = getElement("stock-product");
  const quantityInput = getElement("stock-quantity");
  const drumsToAdd = readNumber(quantityInput);

  if (!storeSelect.value) { showFormError("add-stock-error", "Please choose a store."); markInvalid(storeSelect); return; }
  if (!productSelect.value) { showFormError("add-stock-error", "Please choose a product."); markInvalid(productSelect); return; }
  if (drumsToAdd.rawValue === "") { showFormError("add-stock-error", "Quantity is required."); markInvalid(quantityInput); return; }
  if (Number.isNaN(drumsToAdd.number) || drumsToAdd.number <= 0) {
    showFormError("add-stock-error", "Quantity must be greater than zero."); markInvalid(quantityInput); return;
  }

  const button = getElement("add-stock-button");
  setButtonLoading(button, true, "Updating stock...");
  try {
    // add_stock adds drums × gallons_per_drum inside one database update
    const { error } = await supabaseClient.rpc("add_stock", {
      p_product_id: productSelect.value,
      p_drums: roundTo(drumsToAdd.number, 2),
    });
    if (error) throw error;
    quantityInput.value = "";
    await refreshStoresAndProducts();
    const product = appState.products.find((item) => item.id === productSelect.value);
    showToast(`Added ${formatDrums(drumsToAdd.number)}. ${product ? `New stock: ${formatProductStock(product)}.` : ""}`);
  } catch (error) {
    showFormError("add-stock-error", friendlyError(error, "Stock could not be added."));
  } finally {
    setButtonLoading(button, false);
  }
}

function openEditProductModal(productId) {
  const product = appState.products.find((item) => item.id === productId);
  if (!product) return;
  const currentDrums = roundTo(getProductDrums(product), 4);
  openModal({
    title: `Edit stock — ${product.product_name}`,
    confirmText: "Save changes",
    bodyHtml: `
      <p>${escapeHtml(getStoreName(product.store_id))} · currently ${formatProductStock(product)}</p>
      <div class="field">
        <label for="modal-product-name">Product name</label>
        <input id="modal-product-name" type="text" maxlength="80" value="${escapeHtml(product.product_name)}">
      </div>
      <div class="field-row">
        <div class="field">
          <label for="modal-product-drums">Stock (drums)</label>
          <input id="modal-product-drums" type="number" min="0" step="0.01" inputmode="decimal" value="${currentDrums}">
        </div>
        <div class="field">
          <label for="modal-product-gallons-per-drum">Gallons per drum</label>
          <input id="modal-product-gallons-per-drum" type="number" min="0" step="0.01" inputmode="decimal" value="${Number(product.gallons_per_drum)}">
        </div>
      </div>
      <div class="field">
        <label for="modal-product-threshold">Low-stock threshold (drums)</label>
        <input id="modal-product-threshold" type="number" min="0" step="0.01" inputmode="decimal" value="${Number(product.low_stock_threshold)}">
      </div>`,
    onConfirm: () => updateProduct(productId, currentDrums),
  });
}

async function updateProduct(productId, originalDrums) {
  const product = appState.products.find((item) => item.id === productId);
  const nameInput = getElement("modal-product-name");
  const drumsInput = getElement("modal-product-drums");
  const gallonsPerDrumInput = getElement("modal-product-gallons-per-drum");
  const thresholdInput = getElement("modal-product-threshold");

  const productName = nameInput.value.trim();
  const drums = readNumber(drumsInput);
  const gallonsPerDrum = readNumber(gallonsPerDrumInput);
  const threshold = readNumber(thresholdInput);

  if (!productName) { showFormError("modal-error", "Product name is required."); markInvalid(nameInput); return false; }
  if (Number.isNaN(drums.number) || drums.number < 0) {
    showFormError("modal-error", "Stock cannot be negative."); markInvalid(drumsInput); return false;
  }
  if (Number.isNaN(gallonsPerDrum.number) || gallonsPerDrum.number <= 0) {
    showFormError("modal-error", "Gallons per drum must be greater than zero."); markInvalid(gallonsPerDrumInput); return false;
  }
  if (Number.isNaN(threshold.number) || threshold.number < 0) {
    showFormError("modal-error", "Low-stock threshold cannot be negative."); markInvalid(thresholdInput); return false;
  }

  // Keep the exact gallon figure when the stock and drum size were not changed
  const stockUnchanged = drums.number === originalDrums && gallonsPerDrum.number === Number(product.gallons_per_drum);
  const newQuantityInGallons = stockUnchanged ? Number(product.quantity) : roundTo(drums.number * gallonsPerDrum.number, 2);

  const { error } = await supabaseClient.from("products").update({
    product_name: productName,
    quantity: newQuantityInGallons,
    gallons_per_drum: roundTo(gallonsPerDrum.number, 2),
    low_stock_threshold: roundTo(threshold.number, 2),
  }).eq("id", productId);
  if (error) throw error;
  await refreshStoresAndProducts();
  showToast(`${productName} updated.`);
  return true;
}

function renderProducts() {
  const searchText = getElement("product-search").value.trim().toLowerCase();
  const storeFilter = isOwner() ? getElement("product-store-filter").value : "";
  const products = appState.products.filter((product) => {
    const matchesStore = !storeFilter || product.store_id === storeFilter;
    const text = `${product.product_name} ${getStoreName(product.store_id)}`.toLowerCase();
    return matchesStore && text.includes(searchText);
  });
  const columnCount = isOwner() ? 8 : 7;
  const tableBody = getElement("products-table-body");

  if (products.length === 0) {
    tableBody.innerHTML = emptyRow(columnCount, appState.products.length === 0
      ? (isOwner() ? "No products yet. Add a product above." : "No products in your store yet.")
      : "No products match your search.");
    return;
  }

  tableBody.innerHTML = products.map((product) => {
    const status = getStockStatus(product);
    const storeLabel = `${escapeHtml(getStoreName(product.store_id))}${isStoreActive(product.store_id) ? "" : ' <span class="badge badge-neutral">Inactive</span>'}`;
    const actions = isOwner()
      ? `<td data-label="Actions"><div class="row-actions"><button type="button" class="btn btn-ghost" data-action="edit-product" data-id="${product.id}">Edit stock</button></div></td>`
      : "";
    return `
      <tr>
        <td data-label="Store">${storeLabel}</td>
        <td class="cell-strong" data-label="Product">${escapeHtml(product.product_name)}</td>
        <td class="num cell-strong" data-label="Stock (drums)">${formatDrums(getProductDrums(product))}</td>
        <td class="num" data-label="Gallons">${formatGallons(product.quantity)}</td>
        <td class="num" data-label="Gallons / drum">${formatNumber(product.gallons_per_drum)}</td>
        <td class="num" data-label="Low-stock at">${formatDrums(product.low_stock_threshold)}</td>
        <td data-label="Status"><span class="badge ${status.badge}">${status.label}</span></td>
        ${actions}
      </tr>`;
  }).join("");
}

/* =====================================================================
   9. SELECT MENUS
   ===================================================================== */
function fillSelect(selectElement, options, placeholder) {
  const previousValue = selectElement.value;
  const placeholderHtml = placeholder === null ? "" : `<option value="">${escapeHtml(placeholder)}</option>`;
  selectElement.innerHTML = placeholderHtml + options
    .map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`)
    .join("");
  if (options.some((option) => option.value === previousValue)) {
    selectElement.value = previousValue;
  }
}

function populateAllSelects() {
  const activeStoreOptions = appState.stores
    .filter((store) => store.is_active)
    .map((store) => ({ value: store.id, label: store.location }));
  const allStoreOptions = appState.stores
    .map((store) => ({ value: store.id, label: store.is_active ? store.location : `${store.location} (inactive)` }));

  if (isOwner()) {
    fillSelect(getElement("product-store"), activeStoreOptions, "Select store");
    fillSelect(getElement("stock-store"), activeStoreOptions, "Select store");
    fillSelect(getElement("employee-store"), activeStoreOptions, "Select store");
    fillSelect(getElement("filter-store"), allStoreOptions, "All stores");
    fillSelect(getElement("product-store-filter"), allStoreOptions, "All stores");
    fillSelect(getElement("sale-store"), activeStoreOptions, "Select store");
    getElement("sale-store").disabled = false;
    if (!getElement("product-gallons-per-drum").value) {
      getElement("product-gallons-per-drum").value = String(DEFAULT_GALLONS_PER_DRUM);
    }
  } else {
    // Employees are locked to their assigned store
    const ownStore = appState.currentStore
      ? [{ value: appState.currentStore.id, label: appState.currentStore.location }]
      : [];
    fillSelect(getElement("sale-store"), ownStore, null);
    getElement("sale-store").disabled = true;
  }

  const productNames = [...new Set(appState.products.map((product) => product.product_name))].sort();
  fillSelect(getElement("filter-product"), productNames.map((name) => ({ value: name, label: name })), "All products");

  updateStockProductOptions();
  updateSaleProductOptions();
  updateCustomerSuggestions();
}

function updateStockProductOptions() {
  if (!isOwner()) return;
  const storeId = getElement("stock-store").value;
  const options = appState.products
    .filter((product) => product.store_id === storeId)
    .map((product) => ({ value: product.id, label: product.product_name }));
  fillSelect(getElement("stock-product"), options, storeId ? (options.length ? "Select product" : "No products in this store") : "Choose a store first");
  if (options.length === 1) getElement("stock-product").value = options[0].value;
  updateStockCurrentHint();
}

function updateStockCurrentHint() {
  const product = appState.products.find((item) => item.id === getElement("stock-product").value);
  getElement("stock-current").textContent = product
    ? `Current stock: ${formatProductStock(product)} · 1 drum = ${formatGallons(product.gallons_per_drum)}`
    : "";
}

function updateSaleProductOptions() {
  const storeId = getElement("sale-store").value;
  const options = appState.products
    .filter((product) => product.store_id === storeId)
    .map((product) => ({ value: product.id, label: product.product_name }));
  fillSelect(getElement("sale-product"), options, storeId ? (options.length ? "Select product" : "No products in this store") : "Choose a store first");
  if (options.length === 1) getElement("sale-product").value = options[0].value;
  updateSaleSummary();
}

function updateCustomerSuggestions() {
  const names = new Set();
  [...appState.salesHistory, ...appState.recentSales].forEach((sale) => names.add(sale.customer_name));
  getElement("customer-suggestions").innerHTML = [...names].sort().slice(0, 300)
    .map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
}

/* =====================================================================
   10. RECORD SALE
   The sale and the stock reduction happen together inside the database
   function record_sale(). If anything fails, nothing is saved.
   ===================================================================== */
function resetSaleDateField() {
  const dateInput = getElement("sale-date");
  const today = getTodayDateString();
  dateInput.max = today;
  dateInput.value = today;
  dateInput.disabled = !isOwner();
  getElement("sale-date-hint").hidden = isOwner();
}

function getSelectedSaleProduct() {
  return appState.products.find((product) => product.id === getElement("sale-product").value) || null;
}

/* Shows the total (quantity × price) and the stock left after the sale */
function updateSaleSummary() {
  const quantitySold = Number(getElement("sale-quantity").value) || 0;
  const sellingPrice = Number(getElement("sale-price").value) || 0;
  const totalAmount = roundTo(quantitySold * sellingPrice, 2);
  const product = getSelectedSaleProduct();

  getElement("sale-total").textContent = formatMoney(totalAmount);
  getElement("sale-total-breakdown").textContent = quantitySold > 0 && sellingPrice > 0
    ? `${formatGallons(quantitySold)} × ${formatMoney(sellingPrice)}`
    : "Quantity × selling price";

  const availableElement = getElement("sale-available");
  const remainingElement = getElement("sale-remaining");
  if (!product) {
    availableElement.textContent = "—";
    remainingElement.textContent = "—";
    remainingElement.classList.remove("text-danger");
    return;
  }
  availableElement.textContent = formatProductStock(product);
  const remainingGallons = Number(product.quantity) - quantitySold;
  if (remainingGallons < 0) {
    remainingElement.textContent = "Not enough stock";
    remainingElement.classList.add("text-danger");
  } else {
    remainingElement.textContent = `${formatDrums(remainingGallons / getGallonsPerDrum(product))} (${formatGallons(remainingGallons)})`;
    remainingElement.classList.remove("text-danger");
  }
}

function validateSaleForm() {
  const storeSelect = getElement("sale-store");
  const productSelect = getElement("sale-product");
  const quantityInput = getElement("sale-quantity");
  const priceInput = getElement("sale-price");
  const customerInput = getElement("sale-customer");
  const dateInput = getElement("sale-date");

  const fail = (message, field) => ({ isValid: false, message, field });
  const today = getTodayDateString();
  const quantity = readNumber(quantityInput);
  const price = readNumber(priceInput);
  const customerName = customerInput.value.trim();
  const saleDate = dateInput.value || today;

  if (!storeSelect.value) return fail("Please choose a store.", storeSelect);
  if (!isStoreActive(storeSelect.value)) return fail("This store is deactivated. Sales cannot be recorded for it.", storeSelect);
  if (!productSelect.value) return fail("Please choose a product.", productSelect);
  if (quantity.rawValue === "") return fail("Quantity is required.", quantityInput);
  if (Number.isNaN(quantity.number)) return fail("Quantity must be a number.", quantityInput);
  if (quantity.number <= 0) return fail("Quantity must be greater than zero.", quantityInput);
  if (price.rawValue === "") return fail("Selling price is required.", priceInput);
  if (Number.isNaN(price.number) || price.number <= 0) return fail("Selling price must be greater than zero.", priceInput);
  if (!customerName) return fail("Customer / bar name is required.", customerInput);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate)) return fail("Please enter a valid sale date.", dateInput);
  if (saleDate > today) return fail("Sale date cannot be in the future.", dateInput);
  if (!isOwner() && saleDate !== today) return fail("Employees can only record sales for today.", dateInput);

  const product = getSelectedSaleProduct();
  if (!product || product.store_id !== storeSelect.value) {
    return fail("This product does not belong to the selected store.", productSelect);
  }
  const quantitySold = roundTo(quantity.number, 2);
  if (quantitySold > Number(product.quantity)) {
    return fail(
      `Insufficient stock.\nOnly ${formatGallons(product.quantity)} (${formatDrums(getProductDrums(product))}) are available.`,
      quantityInput,
    );
  }

  return {
    isValid: true,
    values: {
      storeId: storeSelect.value,
      productId: product.id,
      quantitySold,
      sellingPrice: roundTo(price.number, 2),
      customerName,
      saleDate,
    },
  };
}

async function recordSale(event) {
  event.preventDefault();
  if (appState.isSavingSale) return; // blocks double submissions

  const form = getElement("sale-form");
  clearFormError("sale-error");
  clearInvalidFields(form);

  const validation = validateSaleForm();
  if (!validation.isValid) {
    showFormError("sale-error", validation.message);
    markInvalid(validation.field);
    return;
  }

  const { storeId, productId, quantitySold, sellingPrice, customerName, saleDate } = validation.values;
  const submitButton = getElement("sale-submit");
  appState.isSavingSale = true;
  appState.lastSaleProductId = productId;
  setButtonLoading(submitButton, true, "Saving sale...");

  try {
    const { data, error } = await supabaseClient.rpc("record_sale", {
      p_store_id: storeId,
      p_product_id: productId,
      p_quantity: quantitySold,
      p_selling_price: sellingPrice,
      p_customer_name: customerName,
      p_sale_date: saleDate === getTodayDateString() ? null : saleDate,
    });
    if (error) throw error;
    const savedSale = Array.isArray(data) ? data[0] : data;

    submitButton.textContent = "Updating stock...";
    getElement("sale-quantity").value = "";
    getElement("sale-customer").value = "";
    await refreshAfterSale();
    showToast(`Sale saved: ${formatGallons(savedSale.quantity)} to ${savedSale.customer_name} for ${formatMoney(savedSale.total_amount)}.`);
  } catch (error) {
    showFormError("sale-error", friendlyError(error, "The sale could not be saved. Stock was not changed."));
    if (String(error.message || "").includes("INSUFFICIENT_STOCK")) {
      await loadProducts().catch((loadError) => console.error(loadError));
      updateSaleSummary();
    }
  } finally {
    appState.isSavingSale = false;
    setButtonLoading(submitButton, false);
  }
}

async function refreshAfterSale() {
  try {
    await loadProducts();
    await Promise.all([loadDashboard(), loadSalesHistory()]);
    renderProducts();
    renderStores();
    updateStockCurrentHint();
    updateCustomerSuggestions();
    updateSaleSummary();
  } catch (error) {
    showToast(friendlyError(error, "The sale was saved, but the screen could not refresh. Press Refresh."), "warning");
  }
}

/* =====================================================================
   11. SALES HISTORY, SEARCH AND FILTERS
   Filters are sent to the database; RLS still limits employees to
   their own store whatever filter values are sent.
   ===================================================================== */
async function loadSalesHistory() {
  const storeFilter = isOwner() ? getElement("filter-store").value : "";
  const dateFrom = getElement("filter-date-from").value;
  const dateTo = getElement("filter-date-to").value;
  const productFilter = getElement("filter-product").value;
  const customerFilter = getElement("filter-customer").value.trim().replace(/[%_,()]/g, "");

  let query = supabaseClient
    .from("sales")
    .select("id, store_id, product_id, quantity, selling_price, total_amount, customer_name, created_at, stores(location), products(product_name)")
    .order("created_at", { ascending: false })
    .limit(SALES_HISTORY_LIMIT);

  if (storeFilter) query = query.eq("store_id", storeFilter);
  if (dateFrom) query = query.gte("created_at", getDayStartTimestamp(dateFrom));
  if (dateTo) query = query.lt("created_at", getDayStartTimestamp(addDaysToDateString(dateTo, 1)));
  if (customerFilter) query = query.ilike("customer_name", `%${customerFilter}%`);
  if (productFilter) {
    const productIds = appState.products
      .filter((product) => product.product_name === productFilter)
      .map((product) => product.id);
    if (productIds.length === 0) {
      appState.salesHistory = [];
      renderSalesHistory();
      return;
    }
    query = query.in("product_id", productIds);
  }

  const { data, error } = await query;
  if (error) throw error;
  appState.salesHistory = data;
  renderSalesHistory();
}

function getSearchedSales() {
  const searchText = getElement("filter-search").value.trim().toLowerCase();
  if (!searchText) return appState.salesHistory;
  return appState.salesHistory.filter((sale) => {
    const text = [
      sale.customer_name,
      sale.stores?.location,
      sale.products?.product_name,
      formatDate(sale.created_at),
      String(sale.total_amount),
    ].join(" ").toLowerCase();
    return text.includes(searchText);
  });
}

function renderSalesHistory() {
  const sales = getSearchedSales();
  getElement("history-count").textContent = formatNumber(sales.length);
  getElement("history-quantity").textContent = formatNumber(sumBy(sales, (sale) => sale.quantity));
  getElement("history-revenue").textContent = formatMoney(sumBy(sales, (sale) => sale.total_amount));

  const limitNote = getElement("history-limit-note");
  limitNote.hidden = appState.salesHistory.length < SALES_HISTORY_LIMIT;
  limitNote.textContent = `Showing the latest ${formatNumber(SALES_HISTORY_LIMIT)} sales. Use the date filters to see older sales.`;

  getElement("sales-table-body").innerHTML = sales.length === 0
    ? emptyRow(7, appState.salesHistory.length === 0 ? "No sales found for these filters." : "No sales match your search.")
    : sales.map((sale) => `
      <tr>
        <td data-label="Date">${escapeHtml(formatDate(sale.created_at))}<span class="cell-sub">${escapeHtml(formatTime(sale.created_at))}</span></td>
        <td data-label="Store">${escapeHtml(sale.stores?.location || getStoreName(sale.store_id))}</td>
        <td data-label="Product">${escapeHtml(sale.products?.product_name || "")}</td>
        <td data-label="Customer / Bar">${escapeHtml(sale.customer_name)}</td>
        <td class="num" data-label="Quantity">${formatGallons(sale.quantity)}</td>
        <td class="num" data-label="Selling Price">${formatMoney(sale.selling_price)}</td>
        <td class="num cell-strong" data-label="Total Amount">${formatMoney(sale.total_amount)}</td>
      </tr>`).join("");
}

async function applySalesFilters(event) {
  event.preventDefault();
  const dateFrom = getElement("filter-date-from").value;
  const dateTo = getElement("filter-date-to").value;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    showToast("The 'From' date must be before the 'To' date.", "error");
    return;
  }
  const button = getElement("filter-apply");
  setButtonLoading(button, true, "Loading...");
  try {
    await loadSalesHistory();
  } catch (error) {
    showToast(friendlyError(error, "Sales could not be loaded."), "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function resetSalesFilters() {
  getElement("sales-filter-form").reset();
  if (isOwner()) getElement("filter-store").value = "";
  getElement("filter-product").value = "";
  try {
    await loadSalesHistory();
  } catch (error) {
    showToast(friendlyError(error, "Sales could not be loaded."), "error");
  }
}

/* =====================================================================
   12. EMPLOYEES (owner only)
   ===================================================================== */
let employeeSignupClient = null;

/* A separate client that does not save a session, so creating an
   employee account never signs the owner out. */
function getEmployeeSignupClient() {
  if (!employeeSignupClient) {
    employeeSignupClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: "osiki-employee-signup",
      },
    });
  }
  return employeeSignupClient;
}

async function loadEmployees() {
  const [profilesResult, invitesResult] = await Promise.all([
    supabaseClient.from("profiles").select("id, email, role, store_id, is_active, created_at").order("email"),
    supabaseClient.from("employee_invites").select("email, store_id, created_at").order("created_at", { ascending: false }),
  ]);
  if (profilesResult.error) throw profilesResult.error;
  if (invitesResult.error) throw invitesResult.error;
  appState.employees = profilesResult.data;
  appState.invites = invitesResult.data;
}

async function addEmployee(event) {
  event.preventDefault();
  clearFormError("add-employee-error");
  const form = getElement("add-employee-form");
  clearInvalidFields(form);

  const emailInput = getElement("employee-email");
  const passwordInput = getElement("employee-password");
  const storeSelect = getElement("employee-store");
  const email = emailInput.value.trim().toLowerCase();
  const password = passwordInput.value;
  const storeId = storeSelect.value;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showFormError("add-employee-error", "Please enter a valid email address."); markInvalid(emailInput); return;
  }
  if (password.length < 8) {
    showFormError("add-employee-error", "Password must be at least 8 characters."); markInvalid(passwordInput); return;
  }
  if (!storeId) {
    showFormError("add-employee-error", "Please choose the employee's store."); markInvalid(storeSelect); return;
  }
  if (appState.employees.some((profile) => profile.email === email)) {
    showFormError("add-employee-error", "This email already has an account. Use the Team list to change its store.");
    markInvalid(emailInput);
    return;
  }

  const button = getElement("add-employee-button");
  setButtonLoading(button, true, "Creating account...");
  let keepInvite = false;
  try {
    // 1. Record which store this email belongs to
    const { error: inviteError } = await supabaseClient
      .from("employee_invites")
      .upsert({ email, store_id: storeId });
    if (inviteError) throw inviteError;

    // 2. Create the login in Supabase Auth (password is never stored in our tables)
    const { data, error } = await getEmployeeSignupClient().auth.signUp({ email, password });
    if (error) {
      keepInvite = /Signups not allowed/i.test(error.message);
      throw error;
    }
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new Error("EMAIL_ALREADY_REGISTERED");
    }

    form.reset();
    await loadEmployees();
    renderEmployees();
    if (data.session) {
      showToast(`Employee account created for ${email}. They can sign in now.`);
    } else {
      showToast(`Employee account created for ${email}. They must open the confirmation email before signing in.`, "warning");
    }
  } catch (error) {
    if (!keepInvite) {
      await supabaseClient.from("employee_invites").delete().eq("email", email);
    }
    await loadEmployees().catch((loadError) => console.error(loadError));
    renderEmployees();
    showFormError("add-employee-error", friendlyError(error, "The employee account could not be created."));
  } finally {
    setButtonLoading(button, false);
  }
}

async function changeEmployeeStore(profileId, storeId) {
  const profile = appState.employees.find((item) => item.id === profileId);
  if (!profile || !storeId || storeId === profile.store_id) {
    renderEmployees();
    return;
  }
  showLoading("Saving...");
  try {
    const { error } = await supabaseClient.from("profiles").update({ store_id: storeId }).eq("id", profileId);
    if (error) throw error;
    await loadEmployees();
    showToast(`${profile.email} is now assigned to ${getStoreName(storeId)}.`);
  } catch (error) {
    showToast(friendlyError(error, "The store could not be changed."), "error");
  } finally {
    renderEmployees();
    hideLoading();
  }
}

function toggleEmployeeAccess(profileId) {
  const profile = appState.employees.find((item) => item.id === profileId);
  if (!profile) return;

  if (profile.is_active) {
    openModal({
      title: "Disable employee access?",
      confirmText: "Disable access",
      confirmVariant: "danger",
      bodyHtml: `<p>${escapeHtml(profile.email)} will no longer be able to use the system. Their past sales are kept.</p>`,
      onConfirm: async () => {
        const { error } = await supabaseClient.from("profiles").update({ is_active: false }).eq("id", profileId);
        if (error) throw error;
        await loadEmployees();
        renderEmployees();
        showToast(`Access disabled for ${profile.email}.`, "warning");
        return true;
      },
    });
    return;
  }

  if (!profile.store_id) {
    showToast("Assign a store to this employee first, then enable access.", "error");
    return;
  }
  showLoading("Saving...");
  supabaseClient.from("profiles").update({ is_active: true }).eq("id", profileId)
    .then(async ({ error }) => {
      if (error) throw error;
      await loadEmployees();
      showToast(`Access enabled for ${profile.email}.`);
    })
    .catch((error) => showToast(friendlyError(error, "Access could not be enabled."), "error"))
    .finally(() => {
      renderEmployees();
      hideLoading();
    });
}

function removeInvite(email) {
  openModal({
    title: "Remove waiting employee?",
    confirmText: "Remove",
    confirmVariant: "danger",
    bodyHtml: `<p>${escapeHtml(email)} will no longer be assigned to a store automatically.</p>`,
    onConfirm: async () => {
      const { error } = await supabaseClient.from("employee_invites").delete().eq("email", email);
      if (error) throw error;
      await loadEmployees();
      renderEmployees();
      showToast("Removed.");
      return true;
    },
  });
}

function renderEmployees() {
  if (!isOwner()) return;
  const searchText = getElement("employee-search").value.trim().toLowerCase();
  const activeStores = appState.stores.filter((store) => store.is_active);
  const profiles = appState.employees.filter((profile) =>
    `${profile.email} ${profile.role} ${profile.store_id ? getStoreName(profile.store_id) : ""}`.toLowerCase().includes(searchText));

  getElement("employees-table-body").innerHTML = profiles.length === 0
    ? emptyRow(5, appState.employees.length <= 1 ? "No employees yet. Create one with the form." : "No employees match your search.")
    : profiles.map((profile) => {
      if (profile.role === "owner") {
        return `
          <tr>
            <td class="cell-strong" data-label="Email">${escapeHtml(profile.email)}${profile.id === appState.currentUser.id ? '<span class="cell-sub">You</span>' : ""}</td>
            <td data-label="Role"><span class="badge badge-owner">Owner</span></td>
            <td data-label="Assigned store">All stores</td>
            <td data-label="Account status"><span class="badge ${profile.is_active ? "badge-good" : "badge-neutral"}">${profile.is_active ? "Active" : "Disabled"}</span></td>
            <td data-label="Actions"></td>
          </tr>`;
      }
      const storeOptions = [
        profile.store_id ? "" : '<option value="">Not assigned</option>',
        ...activeStores.map((store) =>
          `<option value="${store.id}" ${store.id === profile.store_id ? "selected" : ""}>${escapeHtml(store.location)}</option>`),
        profile.store_id && !isStoreActive(profile.store_id)
          ? `<option value="${profile.store_id}" selected>${escapeHtml(getStoreName(profile.store_id))} (inactive)</option>`
          : "",
      ].join("");
      return `
        <tr>
          <td class="cell-strong" data-label="Email">${escapeHtml(profile.email)}</td>
          <td data-label="Role"><span class="badge badge-neutral">Employee</span></td>
          <td data-label="Assigned store">
            <select class="inline-select" data-action="change-store" data-id="${profile.id}" aria-label="Assigned store for ${escapeHtml(profile.email)}">${storeOptions}</select>
          </td>
          <td data-label="Account status"><span class="badge ${profile.is_active ? "badge-good" : "badge-danger"}">${profile.is_active ? "Active" : "Disabled"}</span></td>
          <td data-label="Actions"><div class="row-actions">
            <button type="button" class="btn btn-ghost ${profile.is_active ? "btn-ghost-danger" : ""}" data-action="toggle-access" data-id="${profile.id}">${profile.is_active ? "Disable" : "Enable"}</button>
          </div></td>
        </tr>`;
    }).join("");

  getElement("invites-section").hidden = appState.invites.length === 0;
  getElement("invites-table-body").innerHTML = appState.invites.map((invite) => `
    <tr>
      <td data-label="Email">${escapeHtml(invite.email)}</td>
      <td data-label="Store">${escapeHtml(getStoreName(invite.store_id))}</td>
      <td data-label="Actions"><div class="row-actions">
        <button type="button" class="btn btn-ghost btn-ghost-danger" data-action="remove-invite" data-email="${escapeHtml(invite.email)}">Remove</button>
      </div></td>
    </tr>`).join("");
}

/* =====================================================================
   13. SETTINGS (owner)
   ===================================================================== */
function renderSettings() {
  if (!appState.currentProfile) return;
  getElement("settings-email").textContent = appState.currentProfile.email;
  getElement("settings-role").textContent = isOwner() ? "Owner (all stores)" : "Employee";
  getElement("settings-gallons-per-drum").textContent = formatGallons(DEFAULT_GALLONS_PER_DRUM);
  getElement("settings-timezone").textContent = `${BUSINESS_TIMEZONE} (GMT)`;
  getElement("settings-project-url").textContent = SUPABASE_URL.replace(/^https?:\/\//, "");
}

async function changePassword(event) {
  event.preventDefault();
  clearFormError("password-error");
  const form = getElement("password-form");
  clearInvalidFields(form);
  const newPasswordInput = getElement("new-password");
  const confirmInput = getElement("confirm-password");

  if (newPasswordInput.value.length < 8) {
    showFormError("password-error", "Password must be at least 8 characters."); markInvalid(newPasswordInput); return;
  }
  if (newPasswordInput.value !== confirmInput.value) {
    showFormError("password-error", "The two passwords do not match."); markInvalid(confirmInput); return;
  }

  const button = getElement("password-button");
  setButtonLoading(button, true, "Updating...");
  try {
    const { error } = await supabaseClient.auth.updateUser({ password: newPasswordInput.value });
    if (error) throw error;
    form.reset();
    showToast("Password updated.");
  } catch (error) {
    showFormError("password-error", friendlyError(error, "The password could not be updated."));
  } finally {
    setButtonLoading(button, false);
  }
}

/* =====================================================================
   14. EVENT LISTENERS
   ===================================================================== */
function bindEventListeners() {
  getElement("login-form").addEventListener("submit", loginUser);
  getElement("logout-button").addEventListener("click", logoutUser);
  getElement("refresh-button").addEventListener("click", refreshEverything);

  // Navigation
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.addEventListener("click", () => showView(link.dataset.view));
  });
  document.querySelectorAll("[data-go-to]").forEach((button) => {
    button.addEventListener("click", () => showView(button.dataset.goTo));
  });
  getElement("menu-button").addEventListener("click", () => {
    if (getElement("sidebar").classList.contains("is-open")) closeSidebar(); else openSidebar();
  });
  getElement("sidebar-backdrop").addEventListener("click", closeSidebar);

  // Stores
  getElement("add-store-form").addEventListener("submit", addStore);
  getElement("store-search").addEventListener("input", renderStores);
  getElement("stores-table-body").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    if (button.dataset.action === "edit-store") openEditStoreModal(button.dataset.id);
    if (button.dataset.action === "deactivate-store") deactivateStore(button.dataset.id);
    if (button.dataset.action === "reactivate-store") reactivateStore(button.dataset.id);
  });

  // Products / stock
  getElement("add-product-form").addEventListener("submit", addProduct);
  getElement("add-stock-form").addEventListener("submit", addStock);
  getElement("stock-store").addEventListener("change", updateStockProductOptions);
  getElement("stock-product").addEventListener("change", updateStockCurrentHint);
  getElement("product-search").addEventListener("input", renderProducts);
  getElement("product-store-filter").addEventListener("change", renderProducts);
  getElement("products-table-body").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action='edit-product']");
    if (button) openEditProductModal(button.dataset.id);
  });

  // Record sale
  getElement("sale-form").addEventListener("submit", recordSale);
  getElement("sale-store").addEventListener("change", updateSaleProductOptions);
  getElement("sale-product").addEventListener("change", updateSaleSummary);
  getElement("sale-quantity").addEventListener("input", updateSaleSummary);
  getElement("sale-price").addEventListener("input", updateSaleSummary);

  // Sales history
  getElement("sales-filter-form").addEventListener("submit", applySalesFilters);
  getElement("filter-reset").addEventListener("click", resetSalesFilters);
  getElement("filter-search").addEventListener("input", renderSalesHistory);

  // Employees
  getElement("add-employee-form").addEventListener("submit", addEmployee);
  getElement("employee-search").addEventListener("input", renderEmployees);
  getElement("employees-table-body").addEventListener("change", (event) => {
    const select = event.target.closest("select[data-action='change-store']");
    if (select) changeEmployeeStore(select.dataset.id, select.value);
  });
  getElement("employees-table-body").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action='toggle-access']");
    if (button) toggleEmployeeAccess(button.dataset.id);
  });
  getElement("invites-table-body").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action='remove-invite']");
    if (button) removeInvite(button.dataset.email);
  });

  // Settings
  getElement("password-form").addEventListener("submit", changePassword);

  // Modal
  getElement("modal-confirm").addEventListener("click", handleModalConfirm);
  getElement("modal-cancel").addEventListener("click", closeModal);
  getElement("modal").querySelector("[data-close-modal]").addEventListener("click", closeModal);
  getElement("modal-body").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.tagName === "INPUT") {
      event.preventDefault();
      handleModalConfirm();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!getElement("modal").hidden) closeModal();
      closeSidebar();
    }
  });

  // Never let an unexpected error fail silently
  window.addEventListener("unhandledrejection", (event) => {
    console.error(event.reason);
    showToast(friendlyError(event.reason), "error");
  });
}

/* =====================================================================
   15. START THE APP
   ===================================================================== */
async function initApp() {
  bindEventListeners();
  getElement("today-label").textContent = new Intl.DateTimeFormat("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: BUSINESS_TIMEZONE,
  }).format(new Date());

  if (!isSupabaseLibraryLoaded) {
    showLoginScreen("The Supabase library could not be loaded. Check your internet connection and reload the page.");
    getElement("login-button").disabled = true;
    return;
  }
  if (!isSupabaseConfigured) {
    getElement("config-warning").hidden = false;
    getElement("login-button").disabled = true;
    return;
  }

  // If the session ends (expired or signed out in another tab), return to login
  supabaseClient.auth.onAuthStateChange((authEvent) => {
    if (authEvent === "SIGNED_OUT" && appState.currentUser) {
      resetAppState();
      showLoginScreen("You have been signed out. Please sign in again.");
    }
  });

  showLoading("Loading...");
  try {
    // getUser() checks the saved session with Supabase before trusting it
    const { data, error } = await supabaseClient.auth.getUser();
    if (!error && data.user) {
      await startSession(data.user);
    } else {
      showLoginScreen();
    }
  } catch (error) {
    console.error(error);
    showLoginScreen();
  } finally {
    hideLoading();
  }
}

document.addEventListener("DOMContentLoaded", initApp);
