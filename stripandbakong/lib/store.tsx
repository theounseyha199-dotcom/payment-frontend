"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  createSpringOrder,
  fetchIamMeAndCustomer,
  fetchProducts,
  fetchSpringOrders,
} from "./api";
import {
  decodeJwtExpiryMs,
  isTokenExpiringSoon,
  refreshIamSession,
  STORE_STORAGE_KEY,
  subscribeSessionEvents,
  syncSessionTokens,
} from "./session-manager";
import {
  CartItem,
  CustomerProfile,
  Order,
  OrderStatus,
  Product,
  SpringOrderResponse,
  User,
} from "./types";

interface StoreState {
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number | null;
  sessionExpiredMessage: string | null;
  user: User | null;
  customer: CustomerProfile | null;
  products: Product[];
  cart: CartItem[];
  orders: Order[];
  hydrated: boolean;
  setIamSession: (session: {
    accessToken: string;
    refreshToken?: string | null;
    expiresAt?: number | null;
    user: User;
    customer: CustomerProfile | null;
  }) => void;
  clearSessionExpiredMessage: () => void;
  refreshProfile: () => Promise<CustomerProfile | null>;
  refreshOrders: () => Promise<Order[]>;
  logout: () => void;
  addToCart: (product: Product, qty?: number) => void;
  updateQuantity: (productId: string, quantity: number) => void;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  placeOrderFromCart: (deliveryAddress?: string) => Promise<Order>;
  createQuickOrder: (product: Product, deliveryAddress?: string) => Promise<Order>;
  updateOrderPayment: (
    orderId: string,
    patch: Partial<
      Pick<
        Order,
        | "status"
        | "paymentMethod"
        | "paymentId"
        | "transactionRef"
        | "stripeSessionId"
        | "khqrMd5"
        | "paidAt"
      >
    >
  ) => void;
  getOrder: (orderId: string) => Order | undefined;
  cartCount: number;
  cartTotal: number;
}

const STORAGE_KEY = STORE_STORAGE_KEY;
const DEFAULT_BUSINESS_ID = "11111111-1111-1111-1111-111111111111";

const StoreContext = createContext<StoreState | null>(null);

function normalizeOrderStatus(raw: string): OrderStatus {
  const lower = (raw || "pending").toLowerCase();
  if (lower === "paid" || lower === "approved") return "paid";
  if (lower === "failed") return "failed";
  if (lower === "expired") return "expired";
  if (lower === "cancelled" || lower === "cancelling") return "cancelled";
  return "pending";
}

function mapSpringOrder(
  so: SpringOrderResponse,
  productsById: Map<string, Product>,
  user: User | null,
  customer: CustomerProfile | null,
  existing?: Order
): Order {
  const mappedItems =
    so.items && so.items.length > 0
      ? so.items.map((item) => {
          const prod = productsById.get(item.productId);
          return {
            productId: item.productId,
            name: prod?.name || `Product ${item.productId.slice(0, 8)}`,
            unitAmount: Number(item.unitPrice),
            quantity: item.quantity,
          };
        })
      : existing?.items || [];

  return {
    id: so.orderId,
    customerId: so.customerId,
    businessId: so.businessId,
    deliveryAddress: so.deliveryAddress || existing?.deliveryAddress || "Phnom Penh, Cambodia",
    customerEmail: customer?.email || user?.email || existing?.customerEmail || "",
    customerName:
      (customer ? `${customer.givenName} ${customer.familyName}`.trim() : "") ||
      user?.name ||
      existing?.customerName ||
      "Customer",
    items: mappedItems,
    total: Number(so.total),
    currency: "USD",
    status: normalizeOrderStatus(so.status),
    paymentId: so.paymentId || existing?.paymentId,
    paymentMethod: existing?.paymentMethod,
    transactionRef: existing?.transactionRef || so.paymentId || undefined,
    stripeSessionId: existing?.stripeSessionId,
    khqrMd5: existing?.khqrMd5,
    createdAt: so.createdAt || existing?.createdAt || new Date().toISOString(),
    paidAt: existing?.paidAt,
  };
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(
    null
  );
  const [user, setUser] = useState<User | null>(null);
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [hydrated, setHydrated] = useState(false);

  const productsById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  // Listen to automatic refresh / expiry events triggered by lib/api.ts
  useEffect(() => {
    return subscribeSessionEvents((event) => {
      if (event.type === "refreshed") {
        setAccessToken(event.session.accessToken);
        setRefreshToken(event.session.refreshToken);
        setExpiresAt(event.session.expiresAt);
        setSessionExpiredMessage(null);
        if (event.session.user) setUser(event.session.user);
        if (event.session.customer) setCustomer(event.session.customer);
      } else {
        setAccessToken(null);
        setRefreshToken(null);
        setExpiresAt(null);
        setUser(null);
        setCustomer(null);
        setSessionExpiredMessage(event.reason);
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as {
            accessToken?: string | null;
            refreshToken?: string | null;
            expiresAt?: number | null;
            user?: User | null;
            customer?: CustomerProfile | null;
            cart?: CartItem[];
            orders?: Order[];
          };
          const resolvedExp =
            parsed.expiresAt ??
            (parsed.accessToken ? decodeJwtExpiryMs(parsed.accessToken) : null);
          syncSessionTokens({
            accessToken: parsed.accessToken || null,
            refreshToken: parsed.refreshToken || null,
            expiresAt: resolvedExp,
          });
          if (parsed.accessToken) setAccessToken(parsed.accessToken);
          if (parsed.refreshToken) setRefreshToken(parsed.refreshToken);
          if (resolvedExp) setExpiresAt(resolvedExp);
          if (parsed.user) setUser(parsed.user);
          if (parsed.customer) setCustomer(parsed.customer);
          if (Array.isArray(parsed.cart)) setCart(parsed.cart);
          if (Array.isArray(parsed.orders)) setOrders(parsed.orders);

          // If stored access token is already expired or expiring soon, silently refresh it now
          if (
            parsed.accessToken &&
            isTokenExpiringSoon(parsed.accessToken, resolvedExp)
          ) {
            void refreshIamSession();
          }
        }
      } catch {
        // ignore corrupted storage
      } finally {
        setHydrated(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep session-manager mirror updated and schedule proactive background refresh
  useEffect(() => {
    if (!hydrated) return;
    syncSessionTokens({ accessToken, refreshToken, expiresAt });

    if (!accessToken || !refreshToken) return;
    const exp = expiresAt ?? decodeJwtExpiryMs(accessToken);
    if (!exp) return;

    const delayMs = Math.max(5_000, exp - Date.now() - 45_000);
    const timer = setTimeout(() => {
      void refreshIamSession();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [accessToken, refreshToken, expiresAt, hydrated]);

  // Load product catalog from Spring Boot Product Service
  useEffect(() => {
    let active = true;
    fetchProducts()
      .then((list) => {
        if (active) setProducts(list);
      })
      .catch(() => {
        // handled on shop page
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          accessToken,
          refreshToken,
          expiresAt,
          user,
          customer,
          cart,
          orders,
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [accessToken, refreshToken, expiresAt, user, customer, cart, orders, hydrated]);

  const setIamSession = useCallback(
    (session: {
      accessToken: string;
      refreshToken?: string | null;
      expiresAt?: number | null;
      user: User;
      customer: CustomerProfile | null;
    }) => {
      const resolvedExp =
        session.expiresAt ?? decodeJwtExpiryMs(session.accessToken);
      syncSessionTokens({
        accessToken: session.accessToken,
        refreshToken: session.refreshToken ?? null,
        expiresAt: resolvedExp,
      });
      setAccessToken(session.accessToken);
      setRefreshToken(session.refreshToken ?? null);
      setExpiresAt(resolvedExp);
      setSessionExpiredMessage(null);
      setUser(session.user);
      setCustomer(session.customer);
    },
    []
  );

  const clearSessionExpiredMessage = useCallback(() => {
    setSessionExpiredMessage(null);
  }, []);

  const logout = useCallback(() => {
    syncSessionTokens({ accessToken: null, refreshToken: null, expiresAt: null });
    setAccessToken(null);
    setRefreshToken(null);
    setExpiresAt(null);
    setSessionExpiredMessage(null);
    setUser(null);
    setCustomer(null);
    setOrders([]);
  }, []);

  const refreshProfile = useCallback(async (): Promise<CustomerProfile | null> => {
    if (!accessToken) return null;
    try {
      const res = await fetchIamMeAndCustomer(accessToken);
      setUser(res.user);
      setCustomer(res.customer);
      return res.customer;
    } catch {
      return customer;
    }
  }, [accessToken, customer]);

  const refreshOrders = useCallback(async (): Promise<Order[]> => {
    if (!accessToken) return [];
    const springOrders = await fetchSpringOrders(accessToken, customer?.customerId);
    let merged: Order[] = [];
    setOrders((prev) => {
      const prevById = new Map(prev.map((o) => [o.id, o]));
      merged = springOrders.map((so) =>
        mapSpringOrder(so, productsById, user, customer, prevById.get(so.orderId))
      );
      return merged;
    });
    return merged;
  }, [accessToken, customer, productsById, user]);

  const addToCart = useCallback((product: Product, qty = 1) => {
    setCart((prev) => {
      const existing = prev.find((i) => i.product.id === product.id);
      if (existing) {
        return prev.map((i) =>
          i.product.id === product.id ? { ...i, quantity: i.quantity + qty } : i
        );
      }
      return [...prev, { product, quantity: qty }];
    });
  }, []);

  const updateQuantity = useCallback((productId: string, quantity: number) => {
    setCart((prev) => {
      if (quantity <= 0) return prev.filter((i) => i.product.id !== productId);
      return prev.map((i) =>
        i.product.id === productId ? { ...i, quantity } : i
      );
    });
  }, []);

  const removeFromCart = useCallback((productId: string) => {
    setCart((prev) => prev.filter((i) => i.product.id !== productId));
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
  }, []);

  const cartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const cartTotal = useMemo(
    () =>
      Number(
        cart
          .reduce((sum, item) => sum + item.product.price * item.quantity, 0)
          .toFixed(2)
      ),
    [cart]
  );

  const placeOrderFromCart = useCallback(
    async (deliveryAddress = "Phnom Penh, Cambodia"): Promise<Order> => {
      if (!accessToken || !user) {
        throw new Error("Please sign in before placing an order.");
      }
      if (cart.length === 0) {
        throw new Error("Your cart is empty.");
      }

      const activeCustomer = customer || (await refreshProfile());
      if (!activeCustomer?.customerId) {
        throw new Error(
          "We couldn't load your profile right now. Please try again in a moment."
        );
      }

      const businessId = cart[0].product.businessId || DEFAULT_BUSINESS_ID;
      const created = await createSpringOrder(accessToken, {
        customerId: activeCustomer.customerId,
        businessId,
        deliveryAddress: deliveryAddress.trim() || "Phnom Penh, Cambodia",
        items: cart.map((item) => ({
          productId: item.product.id,
          quantity: item.quantity,
          unitPrice: Number(item.product.price.toFixed(2)),
        })),
      });

      const order: Order = {
        id: created.orderId,
        customerId: created.customerId,
        businessId: created.businessId,
        deliveryAddress: deliveryAddress.trim() || "Phnom Penh, Cambodia",
        customerEmail: activeCustomer.email || user.email,
        customerName:
          `${activeCustomer.givenName} ${activeCustomer.familyName}`.trim() ||
          user.name,
        items: cart.map((item) => ({
          productId: item.product.id,
          name: item.product.name,
          unitAmount: item.product.price,
          quantity: item.quantity,
        })),
        total: Number(created.total),
        currency: "USD",
        status: normalizeOrderStatus(created.status),
        createdAt: created.createdAt || new Date().toISOString(),
      };

      setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
      setCart([]);
      return order;
    },
    [accessToken, cart, customer, refreshProfile, user]
  );

  const createQuickOrder = useCallback(
    async (
      product: Product,
      deliveryAddress = "Phnom Penh, Cambodia"
    ): Promise<Order> => {
      if (!accessToken || !user) {
        throw new Error("Please sign in to continue.");
      }
      const activeCustomer = customer || (await refreshProfile());
      if (!activeCustomer?.customerId) {
        throw new Error(
          "We couldn't load your profile right now. Please try again in a moment."
        );
      }

      const created = await createSpringOrder(accessToken, {
        customerId: activeCustomer.customerId,
        businessId: product.businessId || DEFAULT_BUSINESS_ID,
        deliveryAddress,
        items: [
          {
            productId: product.id,
            quantity: 1,
            unitPrice: Number(product.price.toFixed(2)),
          },
        ],
      });

      const order: Order = {
        id: created.orderId,
        customerId: created.customerId,
        businessId: created.businessId,
        deliveryAddress,
        customerEmail: activeCustomer.email || user.email,
        customerName:
          `${activeCustomer.givenName} ${activeCustomer.familyName}`.trim() ||
          user.name,
        items: [
          {
            productId: product.id,
            name: product.name,
            unitAmount: product.price,
            quantity: 1,
          },
        ],
        total: Number(created.total),
        currency: "USD",
        status: normalizeOrderStatus(created.status),
        createdAt: created.createdAt || new Date().toISOString(),
      };

      setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
      return order;
    },
    [accessToken, customer, refreshProfile, user]
  );

  const updateOrderPayment = useCallback(
    (
      orderId: string,
      patch: Partial<
        Pick<
          Order,
          | "status"
          | "paymentMethod"
          | "paymentId"
          | "transactionRef"
          | "stripeSessionId"
          | "khqrMd5"
          | "paidAt"
        >
      >
    ) => {
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, ...patch } : o))
      );
    },
    []
  );

  const getOrder = useCallback(
    (orderId: string) => orders.find((o) => o.id === orderId),
    [orders]
  );

  const value = useMemo<StoreState>(
    () => ({
      accessToken,
      refreshToken,
      expiresAt,
      sessionExpiredMessage,
      user,
      customer,
      products,
      cart,
      orders,
      hydrated,
      setIamSession,
      clearSessionExpiredMessage,
      refreshProfile,
      refreshOrders,
      logout,
      addToCart,
      updateQuantity,
      removeFromCart,
      clearCart,
      placeOrderFromCart,
      createQuickOrder,
      updateOrderPayment,
      getOrder,
      cartCount,
      cartTotal,
    }),
    [
      accessToken,
      refreshToken,
      expiresAt,
      sessionExpiredMessage,
      user,
      customer,
      products,
      cart,
      orders,
      hydrated,
      setIamSession,
      clearSessionExpiredMessage,
      refreshProfile,
      refreshOrders,
      logout,
      addToCart,
      updateQuantity,
      removeFromCart,
      clearCart,
      placeOrderFromCart,
      createQuickOrder,
      updateOrderPayment,
      getOrder,
      cartCount,
      cartTotal,
    ]
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

const emptySubscribe = () => () => {};
const EMPTY_CART: CartItem[] = [];
const EMPTY_ORDERS: Order[] = [];
const EMPTY_PRODUCTS: Product[] = [];

function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

export function useStore(): StoreState {
  const ctx = useContext(StoreContext);
  const isClient = useIsClient();
  if (!ctx) throw new Error("useStore must be used inside StoreProvider");

  if (!isClient) {
    return {
      ...ctx,
      accessToken: null,
      refreshToken: null,
      expiresAt: null,
      sessionExpiredMessage: null,
      user: null,
      customer: null,
      products: EMPTY_PRODUCTS,
      cart: EMPTY_CART,
      orders: EMPTY_ORDERS,
      hydrated: false,
      cartCount: 0,
      cartTotal: 0,
    };
  }

  return ctx;
}
