import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  checkDokuOrderStatus,
  calculateDokuExpiry,
  canAutomatedSyncTransition,
  type OrderStatus,
} from "./doku.functions";

// ─── Authenticated Supabase client helper ───
function cleanEnv(val?: string) {
  if (!val) return "";
  return val.replace(/^["']|["']$/g, "").trim();
}

function createAuthClient(token: string) {
  const url = cleanEnv(process.env.SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL);
  const key = cleanEnv(process.env.SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
  if (!url || !key) throw new Error("Missing Supabase environment variables");
  return createClient<Database>(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

function createServiceClient() {
  const url = cleanEnv(process.env.SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL);
  const serviceKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!url || !serviceKey) return null;
  return createClient<Database>(url, serviceKey, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

// ─── Admin verification helper (Hierarchy: Owner > Admin) ───
async function assertAdmin(token: string) {
  const client = createAuthClient(token);
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new Error("Unauthorized");

  // has_role(_user_id, 'admin') returns true for both admin and owner (hierarchy: owner > admin)
  const { data: isAdmin } = await client.rpc("has_role", {
    _user_id: data.user.id,
    _role: "admin",
  });

  if (!isAdmin) throw new Error("Forbidden: not an admin or owner");

  const { data: isOwner } = await client.rpc("has_role", {
    _user_id: data.user.id,
    _role: "owner",
  });

  const role: "owner" | "admin" = isOwner ? "owner" : "admin";
  return { user: data.user, client, role, isOwner: !!isOwner };
}

// ─── Owner verification helper (Owner only) ───
async function assertOwner(token: string) {
  const adminCtx = await assertAdmin(token);
  if (!adminCtx.isOwner) throw new Error("Forbidden: owner access required");
  return adminCtx;
}

// ─── User Activity Logger (Audit Trail) ───
export async function logUserAction(
  client: SupabaseClient<Database>,
  user: { id: string; email?: string | null },
  role: "owner" | "admin",
  action: string,
  entity: string,
  descriptionOrDetails?: string | Record<string, unknown>,
  details?: Record<string, unknown>
) {
  try {
    let description: string | null = null;
    let actualDetails: Record<string, unknown> = {};

    if (typeof descriptionOrDetails === "string") {
      description = descriptionOrDetails;
      actualDetails = details || {};
    } else if (descriptionOrDetails && typeof descriptionOrDetails === "object") {
      actualDetails = descriptionOrDetails;
    }

    await client.from("user_logs").insert({
      user_id: user.id,
      user_email: user.email || "staff@rawtix.com",
      role,
      action,
      entity,
      description,
      details: actualDetails as unknown as Json,
    });
  } catch (e) {
    console.error("Failed to record user log:", e);
  }
}

const tokenSchema = z.object({ token: z.string().min(1) });

export const verifyAdmin = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role, isOwner } = await assertAdmin(data.token);
    return { id: user.id, email: user.email, role, isOwner };
  });

// ─── Dashboard stats (Owner Executive & Admin Operational) ───
export const getAdminDashboardStats = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, role, isOwner } = await assertAdmin(data.token);

    const [ordersRes, productsRes, pendingOrdersRes, proofOrdersRes, processingOrdersRes] = await Promise.all([
      client.from("orders").select("id, total, status, payment_method, created_at"),
      client.from("products").select("id, name, price, status", { count: "exact" }),
      client.from("orders").select("id", { count: "exact", head: true }).eq("status", "pending"),
      client.from("orders").select("id", { count: "exact", head: true }).not("payment_proof_url", "is", null),
      client.from("orders").select("id", { count: "exact", head: true }).eq("status", "processing"),
    ]);

    const allOrders = ordersRes.data || [];
    const paidOrders = allOrders.filter((o) =>
      ["paid", "processing", "shipped", "delivered"].includes(o.status)
    );
    const dbRevenue = paidOrders.reduce((acc, o) => acc + (Number(o.total) || 0), 0);

    const { data: recentOrders } = await client
      .from("orders")
      .select("id, order_number, customer_name, total, status, created_at, payment_proof_url")
      .order("created_at", { ascending: false })
      .limit(6);

    // Team members list for Owner
    let teamMembers: Array<{ id: string; user_id: string; role: "owner" | "admin"; email: string }> = [];
    if (isOwner) {
      const { data: roleRows } = await client
        .from("user_roles")
        .select("id, user_id, role");

      const serviceClient = createServiceClient();
      const usersMap = new Map<string, string>();
      if (serviceClient) {
        try {
          const { data: authUsers } = await serviceClient.auth.admin.listUsers();
          authUsers?.users?.forEach((u) => {
            if (u.id && u.email) usersMap.set(u.id, u.email);
          });
        } catch {
          // fallback
        }
      }

      teamMembers = (roleRows || []).map((r) => ({
        id: r.id,
        user_id: r.user_id,
        role: r.role,
        email: usersMap.get(r.user_id) || "user@rawtix.com",
      }));
    }

    const paidOrderIds = paidOrders.map((o) => o.id);
    const { data: paidOrderItems } =
      paidOrderIds.length > 0
        ? await client
            .from("order_items")
            .select("order_id, product_name, price, quantity")
            .in("order_id", paidOrderIds)
        : { data: [] as Array<{ order_id: string; product_name: string; price: number; quantity: number }> };

    const itemsByOrderId = new Map<string, Array<{ product_name: string; price: number; quantity: number }>>();
    for (const item of paidOrderItems || []) {
      const list = itemsByOrderId.get(item.order_id) || [];
      list.push(item);
      itemsByOrderId.set(item.order_id, list);
    }

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOf7Days = new Date(startOfToday);
    startOf7Days.setDate(startOf7Days.getDate() - 6);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const computePeriod = (
      period: "hari_ini" | "7_hari" | "bulan_ini" | "semua",
      shortName: string,
      fullName: string,
      chartSubtitle: string
    ) => {
      const inRange = (createdAt: string) => {
        if (period === "semua") return true;
        const d = new Date(createdAt);
        if (period === "hari_ini") return d >= startOfToday;
        if (period === "7_hari") return d >= startOf7Days;
        return d >= startOfMonth;
      };

      const filteredAll = allOrders.filter((o) => inRange(o.created_at));
      const filteredPaid = paidOrders.filter((o) => inRange(o.created_at));
      const grossRevenue = filteredPaid.reduce((acc, o) => acc + (Number(o.total) || 0), 0);
      const successfulOrdersCount = filteredPaid.length;
      const avgOrderValue = successfulOrdersCount > 0 ? Math.round(grossRevenue / successfulOrdersCount) : 0;
      const conversionRate =
        filteredAll.length > 0 ? Number(((successfulOrdersCount / filteredAll.length) * 100).toFixed(1)) : 0;

      // Payment method share
      let dokuAmount = 0;
      let bankAmount = 0;
      for (const o of filteredPaid) {
        const amt = Number(o.total) || 0;
        const method = (o.payment_method || "").toLowerCase();
        if (method.includes("doku") || method.includes("qris") || method.includes("va")) {
          dokuAmount += amt;
        } else {
          bankAmount += amt;
        }
      }
      const dokuPct = grossRevenue > 0 ? Math.round((dokuAmount / grossRevenue) * 100) : 0;
      const bankPct = grossRevenue > 0 ? 100 - dokuPct : 0;

      // Top products
      const productMap = new Map<string, { name: string; sold: number; revenue: number }>();
      for (const o of filteredPaid) {
        for (const item of itemsByOrderId.get(o.id) || []) {
          const prev = productMap.get(item.product_name) || { name: item.product_name, sold: 0, revenue: 0 };
          prev.sold += Number(item.quantity) || 0;
          prev.revenue += (Number(item.price) || 0) * (Number(item.quantity) || 0);
          productMap.set(item.product_name, prev);
        }
      }
      const topProducts = Array.from(productMap.values())
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 5);

      // Trend buckets
      const bucketMap = new Map<string, { month: string; revenue: number; orders: number }>();
      if (period === "hari_ini") {
        const slots = ["00:00 - 06:00", "06:00 - 12:00", "12:00 - 18:00", "18:00 - 24:00"];
        slots.forEach((s) => bucketMap.set(s, { month: s, revenue: 0, orders: 0 }));
        for (const o of filteredPaid) {
          const h = new Date(o.created_at).getHours();
          const slot = slots[Math.min(3, Math.floor(h / 6))];
          const b = bucketMap.get(slot)!;
          b.revenue += Number(o.total) || 0;
          b.orders += 1;
        }
      } else if (period === "7_hari") {
        for (let i = 6; i >= 0; i--) {
          const d = new Date(startOfToday);
          d.setDate(d.getDate() - i);
          const label = d.toLocaleDateString("id-ID", { day: "numeric", month: "short" });
          bucketMap.set(label, { month: label, revenue: 0, orders: 0 });
        }
        for (const o of filteredPaid) {
          const label = new Date(o.created_at).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
          const b = bucketMap.get(label);
          if (b) {
            b.revenue += Number(o.total) || 0;
            b.orders += 1;
          }
        }
      } else {
        for (const o of filteredPaid) {
          const label = new Date(o.created_at).toLocaleDateString("id-ID", { month: "short", year: "numeric" });
          const b = bucketMap.get(label) || { month: label, revenue: 0, orders: 0 };
          b.revenue += Number(o.total) || 0;
          b.orders += 1;
          bucketMap.set(label, b);
        }
      }

      const rawTrend = Array.from(bucketMap.values());
      const maxRev = rawTrend.reduce((m, r) => Math.max(m, r.revenue), 0);
      const monthlyTrend = rawTrend.map((r) => ({
        ...r,
        isPeak: maxRev > 0 && r.revenue === maxRev,
      }));

      return {
        shortName,
        fullName,
        grossRevenue,
        growthText:
          successfulOrdersCount > 0
            ? `${successfulOrdersCount} pesanan lunas & selesai`
            : "Belum ada transaksi lunas",
        avgOrderValue,
        successfulOrdersCount,
        conversionRate,
        chartSubtitle,
        monthlyTrend,
        paymentMethodShare: [
          { name: "DOKU Payment Gateway", percentage: dokuPct, amount: dokuAmount },
          { name: "Direct Bank Transfer", percentage: bankPct, amount: bankAmount },
        ],
        topProducts,
      };
    };

    const byPeriod = {
      hari_ini: computePeriod("hari_ini", "Hari Ini", "Hari Ini — Real-time", "Hari Ini • Transaksi Real-time"),
      "7_hari": computePeriod("7_hari", "7 Hari Terakhir", "7 Hari Terakhir", "7 Hari Terakhir • Volume Penjualan Harian"),
      bulan_ini: computePeriod("bulan_ini", "Bulan Ini", "Bulan Ini", "Bulan Ini • Volume Penjualan"),
      semua: computePeriod("semua", "Semua Data", "Semua Data (Real-time)", "Semua Periode • Volume Penjualan"),
    };

    const finalPaidCount = paidOrders.length;
    const finalAov = finalPaidCount > 0 ? Math.round(dbRevenue / finalPaidCount) : 0;

    return {
      role,
      isOwner,
      totalOrders: allOrders.length,
      totalProducts: productsRes.count ?? 0,
      pendingOrders: pendingOrdersRes.count ?? 0,
      proofSubmitted: proofOrdersRes.count ?? 0,
      processingOrders: processingOrdersRes.count ?? 0,
      recentOrders: recentOrders ?? [],
      financials: {
        grossRevenue: dbRevenue,
        avgOrderValue: finalAov,
        successfulOrdersCount: finalPaidCount,
        conversionRate: byPeriod.semua.conversionRate,
        monthlyTrend: byPeriod.semua.monthlyTrend,
        paymentMethodShare: byPeriod.semua.paymentMethodShare,
        topProducts: byPeriod.semua.topProducts,
        byPeriod,
      },
      teamMembers,
    };
  });

// ─── Orders ───
const ordersFilterSchema = z.object({
  token: z.string().min(1),
  status: z.string().optional(),
  page: z.number().int().min(1).default(1),
  perPage: z.number().int().min(1).max(100).default(10),
  search: z.string().optional(),
  dateRange: z.string().optional(),
  paymentMethod: z.string().optional(),
  courier: z.string().optional(),
  sortBy: z.enum(["newest", "oldest"]).optional().default("newest"),
});

export const getAdminOrders = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ordersFilterSchema.parse(input))
  .handler(async ({ data }) => {
    const { client } = await assertAdmin(data.token);

    // 1. Fetch lightweight summary of all orders for global counts and KPI metrics
    const { data: allSummaryOrders } = await client
      .from("orders")
      .select("id, total, status, created_at, payment_method, shipping_method_name");

    const allOrdersList = allSummaryOrders || [];

    // Tab counts
    const counts = {
      all: allOrdersList.length,
      pending: allOrdersList.filter((o) => o.status === "pending").length,
      paid: allOrdersList.filter((o) => o.status === "paid").length,
      processing: allOrdersList.filter((o) => o.status === "processing").length,
      shipped: allOrdersList.filter((o) => o.status === "shipped").length,
      delivered: allOrdersList.filter((o) => o.status === "delivered").length,
      cancelled: allOrdersList.filter((o) => o.status === "cancelled").length,
    };

    // Calculate KPI metrics
    const paidOrCompleted = allOrdersList.filter((o) =>
      ["paid", "processing", "shipped", "delivered"].includes(o.status)
    );
    const dbTotalRevenue = paidOrCompleted.reduce((acc, o) => acc + (o.total || 0), 0);
    const totalRevenue = dbTotalRevenue;

    const pendingOrders = allOrdersList.filter((o) => o.status === "pending");
    const dbPendingAmount = pendingOrders.reduce((acc, o) => acc + (o.total || 0), 0);
    const pendingAmount = dbPendingAmount;

    const needToShipCount = allOrdersList.filter((o) =>
      ["paid", "processing"].includes(o.status)
    ).length;

    const cancelledCount = counts.cancelled;
    const successRate =
      allOrdersList.length > 0
        ? ((paidOrCompleted.length / allOrdersList.length) * 100).toFixed(1)
        : "0.0";

    // Extract available payment methods & couriers
    const paymentMethodsSet = new Set<string>();
    const couriersSet = new Set<string>();
    for (const o of allOrdersList) {
      if (o.payment_method) paymentMethodsSet.add(o.payment_method.trim());
      if (o.shipping_method_name) {
        const firstWord = o.shipping_method_name.trim().split(" ")[0];
        if (firstWord) couriersSet.add(firstWord);
      }
    }

    // 2. Build filtered and paginated query
    let query = client
      .from("orders")
      .select(
        `
        id, order_number, customer_name, email, phone, address, city, province, postal_code,
        subtotal, shipping_cost, total, status, payment_method, shipping_method_name,
        shipping_tracking, created_at, payment_proof_url, payment_proof_submitted_at,
        order_items ( id, product_name, size, quantity, price )
      `,
        { count: "exact" }
      );

    // Filter status
    if (data.status && data.status !== "all") {
      query = query.eq(
        "status",
        data.status as "pending" | "paid" | "processing" | "shipped" | "delivered" | "cancelled"
      );
    }

    // Filter dateRange
    if (data.dateRange && data.dateRange !== "all") {
      const now = new Date();
      if (data.dateRange === "today") {
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
        query = query.gte("created_at", startOfDay);
      } else if (data.dateRange === "7_days") {
        const d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
        query = query.gte("created_at", d);
      } else if (data.dateRange === "30_days") {
        const d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
        query = query.gte("created_at", d);
      }
    }

    // Filter paymentMethod
    if (data.paymentMethod && data.paymentMethod !== "all") {
      query = query.eq("payment_method", data.paymentMethod);
    }

    // Filter courier
    if (data.courier && data.courier !== "all") {
      query = query.ilike("shipping_method_name", `%${data.courier}%`);
    }

    // Filter search
    if (data.search && data.search.trim()) {
      const q = data.search.trim();
      query = query.or(
        `order_number.ilike.%${q}%,customer_name.ilike.%${q}%,email.ilike.%${q}%,phone.ilike.%${q}%,shipping_tracking.ilike.%${q}%`
      );
    }

    // Sort
    query = query.order("created_at", { ascending: data.sortBy === "oldest" });

    // Pagination
    const from = (data.page - 1) * data.perPage;
    const to = from + data.perPage - 1;
    query = query.range(from, to);

    const { data: orders, count, error } = await query;
    if (error) {
      console.error("Gagal memuat pesanan query:", error);
      throw new Error("Gagal memuat pesanan");
    }

    return {
      orders: orders ?? [],
      total: count ?? 0,
      counts,
      metrics: {
        totalRevenue,
        pendingCount: counts.pending,
        pendingAmount,
        needToShipCount,
        successRate,
        cancelledCount,
      },
      availablePaymentMethods: Array.from(paymentMethodsSet),
      availableCouriers: Array.from(couriersSet),
    };
  });

const orderDetailSchema = z.object({
  token: z.string().min(1),
  orderId: z.string().uuid(),
});

export const getAdminOrderDetail = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => orderDetailSchema.parse(input))
  .handler(async ({ data }) => {
    const { client } = await assertAdmin(data.token);

    const { data: order, error } = await client
      .from("orders")
      .select("*")
      .eq("id", data.orderId)
      .single();

    if (error || !order) throw new Error("Pesanan tidak ditemukan");

    const { data: items } = await client
      .from("order_items")
      .select("*")
      .eq("order_id", order.id);

    return { order, items: items ?? [] };
  });

export function canAdminOrderTransition(
  prevStatus: OrderStatus,
  newStatus: OrderStatus
): { allowed: boolean; reason?: string } {
  if (prevStatus === newStatus) return { allowed: true };

  // Cannot transition out of delivered (delivered is terminal)
  if (prevStatus === "delivered") {
    return {
      allowed: false,
      reason: "Pesanan dengan status 'delivered' (selesai) tidak dapat diubah kembali ke status lain.",
    };
  }

  // Cannot transition cancelled orders back to pending
  if (prevStatus === "cancelled" && newStatus === "pending") {
    return {
      allowed: false,
      reason: "Pesanan yang telah dibatalkan tidak dapat diaktifkan kembali menjadi 'pending'.",
    };
  }

  // Once paid/processing/shipped/delivered, cannot downgrade to pending
  if (
    ["paid", "processing", "shipped", "delivered"].includes(prevStatus) &&
    newStatus === "pending"
  ) {
    return {
      allowed: false,
      reason: "Pesanan yang sudah lunas/diproses tidak dapat diturunkan kembali ke status 'pending'.",
    };
  }

  return { allowed: true };
}

const updateStatusSchema = z.object({
  token: z.string().min(1),
  orderId: z.string().uuid(),
  status: z.enum(["pending", "paid", "processing", "shipped", "delivered", "cancelled"]),
});

export const updateOrderStatus = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateStatusSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);

    // Get current order to check previous status
    const { data: currentOrder, error: fetchErr } = await client
      .from("orders")
      .select("order_number, status")
      .eq("id", data.orderId)
      .single();

    if (fetchErr || !currentOrder) throw new Error("Pesanan tidak ditemukan");

    const prevStatus = currentOrder.status as OrderStatus;
    const newStatus = data.status as OrderStatus;

    // Idempotent early return if status is identical
    if (prevStatus === newStatus) {
      return { success: true, message: "Status pesanan tidak berubah" };
    }

    // Validate state machine transition
    const transitionCheck = canAdminOrderTransition(prevStatus, newStatus);
    if (!transitionCheck.allowed) {
      throw new Error(transitionCheck.reason || "Transisi status tidak diizinkan");
    }

    // Update status
    const { error } = await client
      .from("orders")
      .update({ status: newStatus, updated_at: new Date().toISOString() })
      .eq("id", data.orderId);

    if (error) throw new Error("Gagal mengupdate status: " + error.message);

    const statusLabels: Record<string, string> = {
      pending: "Menunggu Pembayaran",
      paid: "Lunas / Terverifikasi",
      processing: "Sedang Diproses",
      shipped: "Dalam Pengiriman",
      delivered: "Selesai / Terkirim",
      cancelled: "Dibatalkan",
    };
    const prevText = statusLabels[prevStatus] || prevStatus;
    const newText = statusLabels[newStatus] || newStatus;

    await logUserAction(
      client,
      user,
      role,
      "UPDATE_ORDER_STATUS",
      `Pesanan #${currentOrder.order_number || data.orderId}`,
      `Mengubah status pesanan dari "${prevText}" menjadi "${newText}".`,
      { previous: prevStatus, new: newStatus, previous_label: prevText, new_label: newText }
    );

    // Stock auto-decrement: ONLY when transitioning FROM pending TO paid
    if (newStatus === "paid" && prevStatus === "pending") {
      const { data: orderItems } = await client
        .from("order_items")
        .select("variant_id, quantity")
        .eq("order_id", data.orderId);

      if (orderItems) {
        for (const item of orderItems) {
          if (!item.variant_id) continue;
          const { data: variant } = await client
            .from("product_variants")
            .select("stock")
            .eq("id", item.variant_id)
            .single();

          if (variant) {
            const newStock = Math.max(0, variant.stock - item.quantity);
            await client
              .from("product_variants")
              .update({ stock: newStock })
              .eq("id", item.variant_id);
          }
        }
      }
    }

    // Stock restore: when cancelling from paid/processing/shipped
    if (newStatus === "cancelled" && ["paid", "processing", "shipped"].includes(prevStatus)) {
      const { data: orderItems } = await client
        .from("order_items")
        .select("variant_id, quantity")
        .eq("order_id", data.orderId);

      if (orderItems) {
        for (const item of orderItems) {
          if (!item.variant_id) continue;
          const { data: variant } = await client
            .from("product_variants")
            .select("stock")
            .eq("id", item.variant_id)
            .single();

          if (variant) {
            await client
              .from("product_variants")
              .update({ stock: variant.stock + item.quantity })
              .eq("id", item.variant_id);
          }
        }
      }
    }

    // Log notification
    await client.from("order_notifications").insert({
      order_id: data.orderId,
      event_type: `status_${newStatus}`,
      channel: "email",
      status: "pending",
    });

    return { success: true };
  });

const syncPaymentSchema = z.object({
  token: z.string().min(1),
  orderId: z.string().uuid(),
});

export interface AdminSyncPaymentResult {
  orderNumber: string;
  previousStatus: OrderStatus;
  currentStatus: OrderStatus;
  gateway: "doku";
  gatewayStatus: string;
  paymentType: string;
  updated: boolean;
  details: Record<string, string | number | boolean>;
}

export const syncPaymentStatusForAdmin = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => syncPaymentSchema.parse(input))
  .handler(async ({ data }): Promise<AdminSyncPaymentResult> => {
    const { client, user, role } = await assertAdmin(data.token);

    const { data: order, error: fetchErr } = await client
      .from("orders")
      .select("id, order_number, status, total, payment_method, payment_reference, created_at")
      .eq("id", data.orderId)
      .single();

    if (fetchErr || !order) throw new Error("Pesanan tidak ditemukan");

    const currentStatus = order.status as OrderStatus;
    let updated = false;
    let targetStatus: OrderStatus = currentStatus;
    const gateway = "doku" as const;
    let statusLabel = "";
    let paymentChannel = order.payment_method || "doku";

    const dokuResult = await checkDokuOrderStatus(order.order_number);
    const expiryInfo = calculateDokuExpiry(order.created_at, 60);
    statusLabel = dokuResult.transactionStatus;

    if (dokuResult.paymentType) {
      paymentChannel = dokuResult.paymentType;
    }

    if (dokuResult.effectiveStatus === "paid") {
      targetStatus = "paid";
    } else if (dokuResult.effectiveStatus === "cancelled") {
      targetStatus = "cancelled";
    } else if (currentStatus === "pending" && expiryInfo.isExpired) {
      // Expiry fallback: payment due date (60 min) has passed
      targetStatus = "cancelled";
      statusLabel = "EXPIRED";
    } else {
      targetStatus = currentStatus;
    }

    // Terminal state protection: prevent automated sync from downgrading paid/processing/shipped/delivered orders
    const canTransition = canAutomatedSyncTransition(currentStatus, targetStatus);

    if (targetStatus !== currentStatus && canTransition) {
      await client
        .from("orders")
        .update({
          status: targetStatus,
          payment_method: paymentChannel,
          updated_at: new Date().toISOString(),
        })
        .eq("id", data.orderId);

      // Decrement stock only for the unpaid -> paid transition.
      if (targetStatus === "paid" && currentStatus === "pending") {
        const { data: orderItems } = await client
          .from("order_items")
          .select("variant_id, quantity")
          .eq("order_id", data.orderId);

        if (orderItems) {
          for (const item of orderItems) {
            if (!item.variant_id) continue;
            const { data: variant } = await client
              .from("product_variants")
              .select("stock")
              .eq("id", item.variant_id)
              .single();

            if (variant) {
              const newStock = Math.max(0, variant.stock - item.quantity);
              await client
                .from("product_variants")
                .update({ stock: newStock })
                .eq("id", item.variant_id);
            }
          }
        }
      }

      // Restore stock if transitioning to cancelled from paid
      if (targetStatus === "cancelled" && ["paid", "processing", "shipped"].includes(currentStatus)) {
        const { data: orderItems } = await client
          .from("order_items")
          .select("variant_id, quantity")
          .eq("order_id", data.orderId);

        if (orderItems) {
          for (const item of orderItems) {
            if (!item.variant_id) continue;
            const { data: variant } = await client
              .from("product_variants")
              .select("stock")
              .eq("id", item.variant_id)
              .single();

            if (variant) {
              await client
                .from("product_variants")
                .update({ stock: variant.stock + item.quantity })
                .eq("id", item.variant_id);
            }
          }
        }
      }

      await logUserAction(
        client,
        user,
        role,
        "SYNC_PAYMENT_STATUS",
        `Pesanan #${order.order_number}`,
        `Sinkronisasi status pembayaran via ${gateway.toUpperCase()} dari "${currentStatus}" menjadi "${targetStatus}".`,
        { gateway, previous: currentStatus, new: targetStatus, gatewayStatus: statusLabel }
      );

      updated = true;
    }

    return {
      orderNumber: order.order_number,
      previousStatus: currentStatus,
      currentStatus: updated ? targetStatus : currentStatus,
      gateway,
      gatewayStatus: statusLabel,
      paymentType: paymentChannel,
      updated,
      details: {} as Record<string, string | number | boolean>,
    };
  });


// ─── Products ───
export const getAdminProducts = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    const { client } = await assertAdmin(data.token);

    const { data: products, error } = await client
      .from("products")
      .select("*, categories(name), product_images(id, url, is_primary, sort_order), product_variants(id, size, stock, sku)")
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: false });

    if (error) throw new Error("Gagal memuat produk");
    return { products: products ?? [] };
  });

const getProductByIdSchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
});

export const getAdminProductById = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => getProductByIdSchema.parse(input))
  .handler(async ({ data }) => {
    const { client } = await assertAdmin(data.token);

    const { data: product, error } = await client
      .from("products")
      .select("*, categories(name), product_images(id, url, is_primary, sort_order), product_variants(id, size, stock, sku)")
      .eq("id", data.id)
      .maybeSingle();

    if (error) throw new Error("Gagal memuat detail produk: " + error.message);
    if (!product) throw new Error("Produk tidak ditemukan");
    return { product };
  });

const productSchema = z.object({
  token: z.string().min(1),
  name: z.string().min(1).max(255),
  slug: z.string().min(1).max(255).regex(/^[a-z0-9-]+$/),
  description: z.string().max(5000).optional().default(""),
  price: z.number().int().min(0),
  categoryId: z.preprocess((val) => (val === "" ? null : val), z.string().uuid().nullable().optional()),
  status: z.enum(["active", "sold_out", "preorder", "draft", "coming_soon"]),
  preorderEstimatedDate: z.preprocess((val) => (val === "" ? null : val), z.string().nullable().optional()),
  featured: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  variants: z.array(z.object({
    size: z.string().min(1).max(50),
    stock: z.number().int().min(0),
    sku: z.string().max(100).optional(),
  })).default([]),
  imageUrl: z.string().max(2000).optional(),
  imageUrls: z.array(z.object({
    url: z.string().max(2000),
    isPrimary: z.boolean(),
    sortOrder: z.number().int(),
  })).optional(),
}).superRefine((data, ctx) => {
  if (data.status === "preorder" && !data.preorderEstimatedDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["preorderEstimatedDate"],
      message: "Tanggal estimasi wajib diisi untuk produk preorder",
    });
  }
});

export const createProduct = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => productSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);

    const { data: product, error } = await client
      .from("products")
      .insert({
        name: data.name,
        slug: data.slug,
        description: data.description || null,
        price: data.price,
        category_id: data.categoryId || null,
        status: data.status,
        preorder_estimated_date: data.preorderEstimatedDate || null,
        featured: data.featured,
        sort_order: data.sortOrder,
      })
      .select("id")
      .single();

    if (error) throw new Error("Gagal membuat produk: " + error.message);

    if (data.variants.length > 0) {
      const variantRows = data.variants.map((v) => ({
        product_id: product.id,
        size: v.size,
        stock: v.stock,
        sku: v.sku || null,
      }));
      const { error: variantsError } = await client.from("product_variants").insert(variantRows);
      if (variantsError) throw new Error("Gagal menyimpan varian: " + variantsError.message);
    }

    // Multiple images support
    if (data.imageUrls && data.imageUrls.length > 0) {
      const imageRows = data.imageUrls.map((img) => ({
        product_id: product.id,
        url: img.url,
        is_primary: img.isPrimary,
        sort_order: img.sortOrder,
      }));
      const { error: imagesError } = await client.from("product_images").insert(imageRows);
      if (imagesError) throw new Error("Gagal menyimpan gambar: " + imagesError.message);
    } else if (data.imageUrl) {
      const { error: imageError } = await client.from("product_images").insert({
        product_id: product.id,
        url: data.imageUrl,
        is_primary: true,
        sort_order: 0,
      });
      if (imageError) throw new Error("Gagal menyimpan gambar: " + imageError.message);
    }

    await logUserAction(
      client,
      user,
      role,
      "CREATE_PRODUCT",
      `Produk: ${data.name}`,
      `Menambahkan produk baru "${data.name}" ke katalog (Harga: Rp ${Number(data.price).toLocaleString("id-ID")}, Slug: ${data.slug}).`,
      { price: data.price, slug: data.slug, name: data.name }
    );
    return { id: product.id };
  });

const updateProductSchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
  name: z.string().min(1).max(255),
  slug: z.string().min(1).max(255).regex(/^[a-z0-9-]+$/),
  description: z.string().max(5000).optional().default(""),
  price: z.number().int().min(0),
  categoryId: z.preprocess((val) => (val === "" ? null : val), z.string().uuid().nullable().optional()),
  status: z.enum(["active", "sold_out", "preorder", "draft", "coming_soon"]),
  preorderEstimatedDate: z.preprocess((val) => (val === "" ? null : val), z.string().nullable().optional()),
  featured: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  variants: z.array(z.object({
    id: z.string().uuid().optional(),
    size: z.string().min(1).max(50),
    stock: z.number().int().min(0),
    sku: z.string().max(100).optional(),
  })).default([]),
  imageUrl: z.string().max(2000).optional(),
  imageUrls: z.array(z.object({
    id: z.string().uuid().optional(),
    url: z.string().max(2000),
    isPrimary: z.boolean(),
    sortOrder: z.number().int(),
  })).optional(),
}).superRefine((data, ctx) => {
  if (data.status === "preorder" && !data.preorderEstimatedDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["preorderEstimatedDate"],
      message: "Tanggal estimasi wajib diisi untuk produk preorder",
    });
  }
});

export const updateProduct = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateProductSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);

    const { error } = await client
      .from("products")
      .update({
        name: data.name,
        slug: data.slug,
        description: data.description || null,
        price: data.price,
        category_id: data.categoryId || null,
        status: data.status,
        preorder_estimated_date: data.preorderEstimatedDate || null,
        featured: data.featured,
        sort_order: data.sortOrder,
      })
      .eq("id", data.id);

    if (error) throw new Error("Gagal mengupdate produk: " + error.message);

    // Replace variants
    const { error: deleteVariantsError } = await client.from("product_variants").delete().eq("product_id", data.id);
    if (deleteVariantsError) throw new Error("Gagal memperbarui varian: " + deleteVariantsError.message);
    if (data.variants.length > 0) {
      const variantRows = data.variants.map((v) => ({
        product_id: data.id,
        size: v.size,
        stock: v.stock,
        sku: v.sku || null,
      }));
      const { error: variantsError } = await client.from("product_variants").insert(variantRows);
      if (variantsError) throw new Error("Gagal menyimpan varian: " + variantsError.message);
    }

    // Replace images
    if (data.imageUrls !== undefined) {
      const { error: deleteImagesError } = await client.from("product_images").delete().eq("product_id", data.id);
      if (deleteImagesError) throw new Error("Gagal memperbarui gambar: " + deleteImagesError.message);
      if (data.imageUrls.length > 0) {
        const imageRows = data.imageUrls.map((img) => ({
          product_id: data.id,
          url: img.url,
          is_primary: img.isPrimary,
          sort_order: img.sortOrder,
        }));
        const { error: imagesError } = await client.from("product_images").insert(imageRows);
        if (imagesError) throw new Error("Gagal menyimpan gambar: " + imagesError.message);
      }
    } else if (data.imageUrl) {
      const { data: existingImg } = await client
        .from("product_images")
        .select("id")
        .eq("product_id", data.id)
        .eq("is_primary", true)
        .maybeSingle();

      if (existingImg) {
        await client
          .from("product_images")
          .update({ url: data.imageUrl })
          .eq("id", existingImg.id);
      } else {
        await client.from("product_images").insert({
          product_id: data.id,
          url: data.imageUrl,
          is_primary: true,
          sort_order: 0,
        });
      }
    }

    await logUserAction(
      client,
      user,
      role,
      "UPDATE_PRODUCT",
      `Produk: ${data.name}`,
      `Memperbarui produk "${data.name}" (Status: ${data.status === "active" ? "Aktif" : "Draft"}, Harga: Rp ${Number(data.price).toLocaleString("id-ID")}).`,
      { id: data.id, status: data.status, price: data.price, name: data.name }
    );
    return { success: true };
  });

const deleteProductSchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
});

export const deleteProduct = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => deleteProductSchema.parse(input))
  .handler(async ({ data }) => {
    // Both owner and admin can delete products
    const { client, user, role } = await assertAdmin(data.token);
    const { data: p } = await client.from("products").select("name").eq("id", data.id).maybeSingle();
    const { error } = await client
      .from("products")
      .delete()
      .eq("id", data.id);
    if (error) throw new Error("Gagal menghapus produk: " + error.message);

    await logUserAction(
      client,
      user,
      role,
      "DELETE_PRODUCT",
      `Hapus Produk: ${p?.name || data.id}`,
      `Menghapus produk "${p?.name || data.id}" dari katalog database.`,
      { id: data.id, name: p?.name }
    );
    return { success: true };
  });

// ─── Categories ───
export const getAdminCategories = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    const { client } = await assertAdmin(data.token);
    const { data: categories, error } = await client
      .from("categories")
      .select("*")
      .order("sort_order", { ascending: true });
    if (error) throw new Error("Gagal memuat kategori");
    return { categories: categories ?? [] };
  });

const categorySchema = z.object({
  token: z.string().min(1),
  name: z.string().min(1).max(100),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
  sortOrder: z.number().int().default(0),
});

export const createCategory = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => categorySchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);
    const { data: cat, error } = await client
      .from("categories")
      .insert({ name: data.name, slug: data.slug, sort_order: data.sortOrder })
      .select("id")
      .single();
    if (error) throw new Error("Gagal membuat kategori: " + error.message);

    await logUserAction(
      client,
      user,
      role,
      "CREATE_CATEGORY",
      `Kategori: ${data.name}`,
      `Menambahkan kategori baru "${data.name}" (slug: ${data.slug}).`,
      { name: data.name, slug: data.slug }
    );
    return { id: cat.id };
  });

const updateCategorySchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
  sortOrder: z.number().int().default(0),
});

export const updateCategory = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateCategorySchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);
    const { error } = await client
      .from("categories")
      .update({ name: data.name, slug: data.slug, sort_order: data.sortOrder })
      .eq("id", data.id);
    if (error) throw new Error("Gagal mengupdate kategori");

    await logUserAction(
      client,
      user,
      role,
      "UPDATE_CATEGORY",
      `Kategori: ${data.name}`,
      `Memperbarui nama atau urutan kategori "${data.name}".`,
      { id: data.id, name: data.name, slug: data.slug }
    );
    return { success: true };
  });

const deleteCategorySchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
});

export const deleteCategory = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => deleteCategorySchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const { data: category, error: categoryError } = await client
      .from("categories")
      .select("slug, name")
      .eq("id", data.id)
      .maybeSingle();
    if (categoryError) throw new Error("Gagal memeriksa kategori");
    if (category?.slug === "signature-pieces") {
      throw new Error("Kategori Signature Pieces wajib dipertahankan untuk katalog utama");
    }
    await client
      .from("products")
      .update({ category_id: null })
      .eq("category_id", data.id);
    const { error } = await client
      .from("categories")
      .delete()
      .eq("id", data.id);
    if (error) throw new Error("Gagal menghapus kategori");

    await logUserAction(
      client,
      user,
      role,
      "DELETE_CATEGORY",
      `Hapus Kategori: ${category?.name || data.id}`,
      `Menghapus kategori produk "${category?.name || data.id}".`,
      { id: data.id, name: category?.name }
    );
    return { success: true };
  });

// ─── Shipping Config & Rates ───
export const getAdminShippingConfig = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    await assertAdmin(data.token);
    const key = process.env.KOMERCE_API_KEY || "";
    const isConfigured = Boolean(key.trim().length > 0);
    const maskedKey = isConfigured
      ? `${key.slice(0, 4)}••••••••${key.slice(-4)}`
      : "Belum diset di .env";

    return {
      provider: "RajaOngkir (Komerce API)",
      endpoint: "https://rajaongkir.komerce.id/api/v1",
      isConfigured,
      maskedKey,
      originId: 17567,
      originDistrict: "Pejaten Barat, Pasar Minggu, Kota Jakarta Selatan",
      couriers: ["JNE (REG, YES, OKE)"],
    };
  });

export const getAdminShippingRates = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    const { client } = await assertAdmin(data.token);
    const { data: rates, error } = await client
      .from("shipping_rates")
      .select("*")
      .order("sort_order", { ascending: true });
    if (error) throw new Error("Gagal memuat shipping rates");
    return { rates: rates ?? [] };
  });

const shippingRateSchema = z.object({
  token: z.string().min(1),
  name: z.string().min(1).max(100),
  price: z.number().int().min(0),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

export const createShippingRate = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => shippingRateSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);
    if (data.isDefault) {
      await client.from("shipping_rates").update({ is_default: false }).eq("is_default", true);
    }
    const { data: rate, error } = await client
      .from("shipping_rates")
      .insert({ name: data.name, price: data.price, is_default: data.isDefault, active: data.active, sort_order: data.sortOrder })
      .select("id")
      .single();
    if (error) throw new Error("Gagal membuat shipping rate");

    await logUserAction(
      client,
      user,
      role,
      "CREATE_SHIPPING_RATE",
      `Tarif Pengiriman: ${data.name}`,
      `Menambahkan opsi tarif pengiriman "${data.name}" seharga Rp ${Number(data.price).toLocaleString("id-ID")}.`,
      { name: data.name, price: data.price }
    );
    return { id: rate.id };
  });

const updateShippingRateSchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  price: z.number().int().min(0),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

export const updateShippingRate = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateShippingRateSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertAdmin(data.token);
    if (data.isDefault) {
      await client.from("shipping_rates").update({ is_default: false }).eq("is_default", true);
    }
    const { error } = await client
      .from("shipping_rates")
      .update({ name: data.name, price: data.price, is_default: data.isDefault, active: data.active, sort_order: data.sortOrder })
      .eq("id", data.id);
    if (error) throw new Error("Gagal mengupdate shipping rate");

    await logUserAction(
      client,
      user,
      role,
      "UPDATE_SHIPPING_RATE",
      `Tarif Pengiriman: ${data.name}`,
      `Memperbarui tarif pengiriman "${data.name}" menjadi Rp ${Number(data.price).toLocaleString("id-ID")}.`,
      { id: data.id, name: data.name, price: data.price }
    );
    return { success: true };
  });

const deleteShippingRateSchema = z.object({
  token: z.string().min(1),
  id: z.string().uuid(),
});

export const deleteShippingRate = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => deleteShippingRateSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const { data: rate } = await client.from("shipping_rates").select("name").eq("id", data.id).maybeSingle();
    const { error } = await client
      .from("shipping_rates")
      .delete()
      .eq("id", data.id);
    if (error) throw new Error("Gagal menghapus shipping rate");

    await logUserAction(
      client,
      user,
      role,
      "DELETE_SHIPPING_RATE",
      `Hapus Tarif: ${rate?.name || data.id}`,
      `Menghapus opsi tarif pengiriman "${rate?.name || data.id}".`,
      { id: data.id, name: rate?.name }
    );
    return { success: true };
  });

// ─── Admin Image Management ───
const deleteImageSchema = z.object({
  token: z.string().min(1),
  imageId: z.string().uuid(),
  productId: z.string().uuid(),
});

export const deleteProductImage = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => deleteImageSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);

    const { data: img } = await client
      .from("product_images")
      .select("is_primary")
      .eq("id", data.imageId)
      .single();

    await client.from("product_images").delete().eq("id", data.imageId);

    // If deleted image was primary, set next image as primary
    if (img?.is_primary) {
      const { data: nextImg } = await client
        .from("product_images")
        .select("id")
        .eq("product_id", data.productId)
        .order("sort_order", { ascending: true })
        .limit(1)
        .maybeSingle();

      if (nextImg) {
        await client
          .from("product_images")
          .update({ is_primary: true })
          .eq("id", nextImg.id);
      }
    }

    await logUserAction(
      client,
      user,
      role,
      "DELETE_PRODUCT_IMAGE",
      `Hapus Foto Produk`,
      `Menghapus salah satu foto dari katalog produk.`,
      { imageId: data.imageId, productId: data.productId }
    );
    return { success: true };
  });

// ─── Role management functions (Owner Hierarchy) ───
export const getAdminRolesList = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, role, isOwner } = await assertAdmin(data.token);
    const { data: roles, error } = await client
      .from("user_roles")
      .select("id, user_id, role")
      .order("role", { ascending: false });

    if (error) throw new Error(error.message);
    return { roles: roles || [], currentRole: role, isOwner };
  });

const assignRoleSchema = z.object({
  token: z.string().min(1),
  targetUserId: z.string().uuid(),
  role: z.enum(["admin", "owner"]),
});

export const assignAdminRole = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => assignRoleSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const { error } = await client.from("user_roles").upsert(
      {
        user_id: data.targetUserId,
        role: data.role,
      },
      { onConflict: "user_id,role" }
    );

    if (error) throw new Error(error.message);

    await logUserAction(
      client,
      user,
      role,
      "ASSIGN_ROLE",
      `Otoritas Tim: ${data.role.toUpperCase()}`,
      `Menetapkan peran "${data.role.toUpperCase()}" kepada pengguna (ID: ${data.targetUserId.slice(0, 8)}...).`,
      { assigned_role: data.role, target_user_id: data.targetUserId }
    );
    return { success: true };
  });

const removeRoleSchema = z.object({
  token: z.string().min(1),
  roleId: z.string().uuid(),
});

export const removeAdminRole = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => removeRoleSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const { error } = await client.from("user_roles").delete().eq("id", data.roleId);
    if (error) throw new Error(error.message);

    await logUserAction(
      client,
      user,
      role,
      "REMOVE_ROLE",
      `Cabut Otoritas Tim`,
      `Mencabut hak akses tim (Role ID: ${data.roleId.slice(0, 8)}...).`,
      { role_id: data.roleId }
    );
    return { success: true };
  });

// ─── Owner Direct Team Management (Full CRUD for Admin & Owner) ───
const createTeamUserSchema = z.object({
  token: z.string().min(1),
  email: z.string().email("Format email tidak valid"),
  password: z.string().min(6, "Password minimal 6 karakter"),
  role: z.enum(["owner", "admin"]).default("admin"),
});

export const createTeamUser = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => createTeamUserSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const serviceClient = createServiceClient();
    if (!serviceClient) throw new Error("Service role Supabase belum terkonfigurasi");

    let targetUserId: string;

    // Check if user already exists in auth
    const { data: userList } = await serviceClient.auth.admin.listUsers();
    const existing = userList?.users?.find(
      (u) => u.email?.toLowerCase() === data.email.toLowerCase()
    );

    if (existing) {
      targetUserId = existing.id;
    } else {
      const { data: newUser, error: createErr } = await serviceClient.auth.admin.createUser({
        email: data.email,
        password: data.password,
        email_confirm: true,
      });

      if (createErr || !newUser.user) {
        throw new Error("Gagal membuat user auth: " + (createErr?.message || "Unknown error"));
      }
      targetUserId = newUser.user.id;
    }

    // Upsert role into public.user_roles
    const { error: roleErr } = await serviceClient.from("user_roles").upsert(
      {
        user_id: targetUserId,
        role: data.role,
      },
      { onConflict: "user_id,role" }
    );

    if (roleErr) throw new Error("Gagal menetapkan peran pengguna: " + roleErr.message);

    const roleName = data.role === "owner" ? "Owner" : "Admin";
    await logUserAction(
      client,
      user,
      role,
      "CREATE_USER",
      `Tambah Pengguna: ${data.email}`,
      `Owner menambahkan akun pengguna baru (${data.email}) dengan peran ${roleName}.`,
      { target_email: data.email, target_user_id: targetUserId, assigned_role: data.role }
    );

    return { success: true, email: data.email, userId: targetUserId, role: data.role };
  });

// Backward compatible alias
export const createAdminStaff = createTeamUser;

const updateTeamUserSchema = z.object({
  token: z.string().min(1),
  userId: z.string().uuid(),
  roleId: z.string().uuid(),
  newEmail: z.string().email("Format email tidak valid").optional(),
  newPassword: z.string().min(6, "Password minimal 6 karakter").optional(),
  newRole: z.enum(["owner", "admin"]).optional(),
});

export const updateTeamUser = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateTeamUserSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const serviceClient = createServiceClient();
    if (!serviceClient) throw new Error("Service role Supabase belum terkonfigurasi");

    // 1. Update Auth credentials (Email / Password) if provided
    const authUpdates: Record<string, string | boolean> = {};
    if (data.newEmail) authUpdates.email = data.newEmail;
    if (data.newPassword) authUpdates.password = data.newPassword;

    if (Object.keys(authUpdates).length > 0) {
      authUpdates.email_confirm = true;
      const { error: authErr } = await serviceClient.auth.admin.updateUserById(
        data.userId,
        authUpdates
      );
      if (authErr) throw new Error("Gagal memperbarui data login: " + authErr.message);
    }

    // 2. Update Role if provided
    if (data.newRole) {
      if (data.newRole === "admin") {
        const { data: currentRoleData } = await serviceClient
          .from("user_roles")
          .select("role")
          .eq("id", data.roleId)
          .maybeSingle();

        if (currentRoleData?.role === "owner") {
          const { count } = await serviceClient
            .from("user_roles")
            .select("id", { count: "exact", head: true })
            .eq("role", "owner");

          if ((count ?? 0) <= 1) {
            throw new Error(
              "Sistem harus memiliki minimal satu Owner yang aktif. Tidak dapat mendemosikan satu-satunya Owner."
            );
          }
        }
      }

      const { error: roleErr } = await serviceClient
        .from("user_roles")
        .update({ role: data.newRole })
        .eq("id", data.roleId);
      if (roleErr) throw new Error("Gagal memperbarui hak akses peran: " + roleErr.message);
    }

    const updatedRoleText = data.newRole ? ` (Peran diubah ke ${data.newRole})` : "";
    await logUserAction(
      client,
      user,
      role,
      "UPDATE_USER",
      `Edit Pengguna: ${data.newEmail || data.userId}`,
      `Owner memperbarui profil/kredensial pengguna (${data.newEmail || data.userId})${updatedRoleText}.`,
      {
        target_user_id: data.userId,
        updated_email: data.newEmail,
        updated_role: data.newRole,
        password_changed: !!data.newPassword,
      }
    );

    return { success: true };
  });

const deleteTeamUserSchema = z.object({
  token: z.string().min(1),
  roleId: z.string().uuid(),
  userId: z.string().uuid(),
  email: z.string().optional(),
});

export const deleteTeamUser = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => deleteTeamUserSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);
    const serviceClient = createServiceClient();

    // Prevent deleting own logged in account
    if (data.userId === user.id) {
      throw new Error("Tidak dapat menghapus akun Anda sendiri saat ini sedang aktif digunakan");
    }

    // Check if target user has owner role and ensure at least one owner remains
    const { data: targetRoleData } = await client
      .from("user_roles")
      .select("role")
      .eq("id", data.roleId)
      .maybeSingle();

    if (targetRoleData?.role === "owner") {
      const { count } = await client
        .from("user_roles")
        .select("id", { count: "exact", head: true })
        .eq("role", "owner");

      if ((count ?? 0) <= 1) {
        throw new Error(
          "Sistem harus memiliki minimal satu Owner yang aktif. Tidak dapat menghapus satu-satunya Owner."
        );
      }
    }

    // Delete role from user_roles
    const { error: delErr } = await client
      .from("user_roles")
      .delete()
      .eq("id", data.roleId);

    if (delErr) throw new Error("Gagal mencabut hak akses: " + delErr.message);

    // Optionally remove from Auth
    if (serviceClient) {
      try {
        await serviceClient.auth.admin.deleteUser(data.userId);
      } catch (e) {
        // user role already deleted
      }
    }

    await logUserAction(
      client,
      user,
      role,
      "REMOVE_USER",
      `Hapus Pengguna: ${data.email || data.userId}`,
      `Owner menghapus pengguna (${data.email || data.userId}) dan mencabut seluruh hak aksesnya.`,
      { target_user_id: data.userId, target_email: data.email, role_id: data.roleId }
    );

    return { success: true };
  });

// Backward compatible alias
export const deleteAdminStaff = deleteTeamUser;

// ─── Site Settings (Owner Exclusive Customizer) ───
const getSiteSettingsSchema = z.object({
  key: z.string().default("homepage_hero"),
});

export interface SiteHeroSettings {
  headline?: string;
  subheadline?: string;
  cta_text?: string;
  cta_link?: string;
  background_image?: string;
  overlay_opacity?: number;
}

export const getSiteSettings = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => getSiteSettingsSchema.parse(input))
  .handler(async ({ data }): Promise<SiteHeroSettings | null> => {
    const url = process.env.SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    const client = createClient<Database>(url!, key!);
    const { data: setting, error } = await client
      .from("site_settings")
      .select("key, value, updated_at")
      .eq("key", data.key)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return (setting?.value as unknown as SiteHeroSettings) || null;
  });

const updateSiteSettingsSchema = z.object({
  token: z.string().min(1),
  key: z.string().default("homepage_hero"),
  value: z.record(z.unknown()),
});

export const updateSiteSettings = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateSiteSettingsSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, user, role } = await assertOwner(data.token);

    const { error } = await client.from("site_settings").upsert({
      key: data.key,
      value: data.value as unknown as Json,
      updated_at: new Date().toISOString(),
      updated_by: user.id,
    });

    if (error) throw new Error("Gagal menyimpan pengaturan: " + error.message);

    const bgInfo = data.value.background_image ? "gambar latar belakang kustom aktif" : "latar belakang standar";
    await logUserAction(
      client,
      user,
      role,
      "UPDATE_HOMEPAGE_LAYOUT",
      "Kustomisasi Layout & Background Hero Tampilan Awal",
      `Memperbarui tampilan Hero: Judul diatur ke "${data.value.headline}", overlay ${data.value.overlay_opacity}%, dan ${bgInfo}.`,
      {
        headline: data.value.headline,
        subheadline: data.value.subheadline,
        cta_text: data.value.cta_text,
        cta_link: data.value.cta_link,
        has_custom_bg: !!data.value.background_image,
        overlay_opacity: data.value.overlay_opacity,
      }
    );

    return { success: true };
  });

// ─── User Logs (Audit Trail for Owner & Admin) ───
const getUserLogsSchema = z.object({
  token: z.string().min(1),
  limit: z.number().int().min(1).max(200).default(50),
});

export const getUserLogs = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => getUserLogsSchema.parse(input))
  .handler(async ({ data }) => {
    const { client, role, isOwner } = await assertAdmin(data.token);

    let query = client
      .from("user_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(data.limit);

    // CRITICAL SECURITY & VISIBILITY RULE:
    // Owner can see all logs (both Admin logs and Owner logs).
    // Admin can ONLY see logs where role is 'admin' (other admins & self).
    // Admin CANNOT see Owner logs!
    if (!isOwner) {
      query = query.eq("role", "admin");
    }

    const { data: logs, error } = await query;

    if (error) throw new Error("Gagal memuat user log: " + error.message);
    return { logs: logs || [], viewerRole: role, isOwner };
  });

