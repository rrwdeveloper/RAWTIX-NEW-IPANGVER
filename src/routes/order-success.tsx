import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { z } from "zod";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  getOrderByNumber,
  syncOrderPaymentStatus,
  submitPaymentProof,
  type DetailedOrderResult,
} from "@/utils/orders.functions";
import { useServerFn } from "@tanstack/react-start";
import { formatPrice } from "@/lib/utils";
import {
  Check,
  Clock,
  X,
  RefreshCw,
  Copy,
  CheckCheck,
  AlertCircle,
  CreditCard,
  ExternalLink,
  QrCode,
  UploadCloud,
  MessageCircle,
  Download,
  User,
  ShieldCheck,
  ImageIcon,
  Globe,
  ArrowUpRight,
  Building2,
} from "lucide-react";
import { toast } from "sonner";
import { saveOrderToHistory, updateStoredOrderStatus } from "@/lib/orderStorage";

const searchSchema = z.object({
  order: z.string().optional(),
});

export const Route = createFileRoute("/order-success")({
  validateSearch: (search) => searchSchema.parse(search),
  component: OrderSuccessPage,
});

function OrderSuccessPage() {
  const { order: orderNumber } = useSearch({ from: "/order-success" });
  const [orderData, setOrderData] = useState<DetailedOrderResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"local-qris" | "local-va" | "international">("local-qris");

  // Payment proof states
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState<string | null>(null);
  const [uploadingProof, setUploadingProof] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitProofFn = useServerFn(submitPaymentProof);

  const fetchOrder = useCallback(
    async (showFeedback = false) => {
      if (!orderNumber) return;
      if (showFeedback) setChecking(true);
      try {
        const data = await syncOrderPaymentStatus({ data: { orderNumber } });
        if (data) {
          setOrderData(data);
          saveOrderToHistory({
            orderNumber: data.order_number,
            total: data.total,
            email: data.email,
            customerName: data.customer_name,
            createdAt: data.created_at,
            status: data.status,
            itemCount: (data.items || []).reduce((acc, i) => acc + i.quantity, 0),
            itemsSummary: (data.items || []).map((i) => `${i.product_name} (${i.size}) x${i.quantity}`).join(", "),
          });
          if (showFeedback) {
            if (data.status === "paid") {
              toast.success("Pembayaran terkonfirmasi! Pesanan lunas.");
            } else if (data.status === "cancelled") {
              toast.error(
                data.expiry_time && new Date(data.expiry_time).getTime() <= Date.now()
                  ? "Batas waktu pembayaran telah kedaluwarsa."
                  : "Pembayaran dibatalkan atau ditolak."
              );
            } else {
              toast.info("Status pesanan saat ini: Menunggu Pembayaran.");
            }
          }
        }
      } catch (err) {
        console.error("Gagal sinkron status:", err);
        if (showFeedback) {
          toast.error("Gagal memeriksa status pembayaran. Silakan coba lagi.");
        }
      } finally {
        setLoading(false);
        if (showFeedback) setChecking(false);
      }
    },
    [orderNumber]
  );

  const [countdownText, setCountdownText] = useState<string | null>(null);

  // Initial load
  useEffect(() => {
    if (!orderNumber) {
      setLoading(false);
      return;
    }
    fetchOrder(false);
  }, [orderNumber, fetchOrder]);

  // Live countdown timer for active pending payment
  useEffect(() => {
    if (!orderData?.expiry_time || orderData.status !== "pending") {
      setCountdownText(null);
      return;
    }

    const expiryMs = new Date(orderData.expiry_time).getTime();
    if (isNaN(expiryMs)) return;

    const updateCountdown = () => {
      const remainingSeconds = Math.max(0, Math.floor((expiryMs - Date.now()) / 1000));
      if (remainingSeconds <= 0) {
        setCountdownText("Waktu Habis");
        // Automatically sync to update status to expired on client
        fetchOrder(false);
      } else {
        const mins = Math.floor(remainingSeconds / 60);
        const secs = remainingSeconds % 60;
        setCountdownText(`${mins}m ${secs < 10 ? "0" : ""}${secs}s`);
      }
    };

    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [orderData?.expiry_time, orderData?.status, fetchOrder]);

  const isOrderPending = orderData?.status === "pending";

  // Bounded polling if pending; stops immediately on terminal states (paid/cancelled)
  useEffect(() => {
    if (!orderNumber || !isOrderPending) return;

    let pollCount = 0;
    const maxPolls = 60; // 60 cycles (~8 mins active polling)

    const interval = setInterval(() => {
      pollCount++;
      if (pollCount > maxPolls) {
        clearInterval(interval);
        return;
      }

      getOrderByNumber({ data: { orderNumber } })
        .then((fresh) => {
          if (fresh) {
            setOrderData((prev) => {
              if (prev && fresh.status !== prev.status) {
                updateStoredOrderStatus(fresh.order_number, fresh.status);
                if (fresh.status === "paid") {
                  toast.success("Pembayaran Anda berhasil terverifikasi!");
                } else if (fresh.status === "cancelled") {
                  toast.error(
                    fresh.expiry_time && new Date(fresh.expiry_time).getTime() <= Date.now()
                      ? "Batas waktu pembayaran telah kedaluwarsa."
                      : "Status pembayaran berubah menjadi dibatalkan/kedaluwarsa."
                  );
                }
              }
              return fresh;
            });
          }
        })
        .catch(() => {});
    }, 8000);

    return () => clearInterval(interval);
  }, [orderNumber, isOrderPending]);

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    toast.success("Tersalin ke papan klip");
    setTimeout(() => setCopiedKey(null), 2500);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      toast.error("Ukuran file maksimal 5 MB");
      return;
    }

    setProofFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      setProofPreview(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  const handleUploadProof = async () => {
    if (!orderNumber || !proofFile || !proofPreview) {
      toast.error("Pilih file bukti pembayaran terlebih dahulu");
      return;
    }

    setUploadingProof(true);
    try {
      const res = await submitProofFn({
        data: {
          orderNumber,
          fileBase64: proofPreview,
          fileName: proofFile.name,
          contentType: proofFile.type,
        },
      });

      if (res?.success) {
        toast.success("Bukti pembayaran berhasil diunggah! Menunggu konfirmasi admin.");
        setProofFile(null);
        setProofPreview(null);
        fetchOrder(false);
      }
    } catch (err) {
      console.error("Gagal unggah bukti:", err);
      toast.error(err instanceof Error ? err.message : "Gagal mengunggah bukti pembayaran");
    } finally {
      setUploadingProof(false);
    }
  };

  if (!orderNumber) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <Header />
        <div className="pt-[72px] flex items-center justify-center py-32">
          <div className="text-center">
            <p className="text-muted-foreground text-sm">Tidak ada pesanan ditemukan.</p>
            <Link
              to="/shop"
              className="mt-4 inline-block text-xs tracking-[0.2em] uppercase border-b border-foreground pb-1"
            >
              Belanja
            </Link>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <Header />
        <div className="pt-[72px] flex flex-col items-center justify-center py-32 space-y-4">
          <RefreshCw className="w-6 h-6 animate-spin text-muted-foreground" />
          <p className="text-sm text-muted-foreground tracking-wider uppercase text-xs">
            Menyinkronkan status pesanan...
          </p>
        </div>
        <Footer />
      </div>
    );
  }

  const isPending = !orderData || orderData.status === "pending";
  const isPaid = orderData?.status === "paid";
  const isCancelled = orderData?.status === "cancelled";
  const isExpired =
    isCancelled &&
    (orderData?.expiry_time ? new Date(orderData.expiry_time).getTime() <= Date.now() : true);

  const isDokuGatewayUrl = Boolean(
    orderData?.payment_proof_url &&
    orderData.payment_proof_url.startsWith("http") &&
    orderData.payment_proof_url.includes("doku.com")
  );

  const hasSubmittedProof = Boolean(
    orderData?.payment_proof_submitted_at ||
    (orderData?.payment_proof_url && !orderData.payment_proof_url.includes("doku.com"))
  );

  const waMessage = orderData
    ? `Halo Admin RAWTIX, saya ingin konfirmasi pembayaran pesanan saya:

• Nomor Pesanan : ${orderData.order_number}
• Nama Pemesan  : ${orderData.customer_name}
• Total Tagihan : Rp ${orderData.total.toLocaleString("id-ID")}
• Metode Bayar  : DOKU (${activeTab === "qris" ? "QRIS" : "DOKU ID: 1208636329"})
• Status Bukti  : ${hasSubmittedProof ? "Sudah diupload di web" : "Akan dilampirkan via chat"}

Mohon dicek dan diverifikasi agar pesanan segera diproses. Terima kasih!`
    : "";

  const waUrl = `https://wa.me/6285719636329?text=${encodeURIComponent(waMessage)}`;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Header />
      <main className="pt-[72px] flex items-center justify-center py-16 px-4 sm:px-6">
        <div className="max-w-xl w-full space-y-8">
          {/* Header Status Visual */}
          {isPaid && (
            <div className="text-center space-y-4">
              <div className="w-14 h-14 mx-auto border border-emerald-500/40 bg-emerald-500/10 flex items-center justify-center">
                <Check className="w-7 h-7 text-emerald-400" />
              </div>
              <h1 className="font-heading text-sm sm:text-base tracking-[0.3em] uppercase text-emerald-400">
                Pesanan Diterima — Pembayaran Berhasil
              </h1>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Terima kasih telah berbelanja di RAWTIX. Pembayaran Anda telah kami terima dan pesanan Anda akan segera diproses untuk pengiriman.
              </p>
            </div>
          )}

          {isPending && (
            <div className="text-center space-y-4">
              <div className="w-14 h-14 mx-auto border border-amber-500/40 bg-amber-500/10 flex items-center justify-center">
                <Clock className="w-7 h-7 text-amber-400 animate-pulse" />
              </div>
              <h1 className="font-heading text-sm sm:text-base tracking-[0.3em] uppercase text-amber-400">
                Menunggu Pembayaran
              </h1>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Pesanan telah dicatat, namun <strong className="text-foreground">belum dibayar</strong>. Silakan selesaikan pembayaran ke rekening DOKU di bawah agar pesanan segera kami proses.
              </p>
            </div>
          )}

          {isCancelled && (
            <div className="text-center space-y-4">
              <div className="w-14 h-14 mx-auto border border-destructive/40 bg-destructive/10 flex items-center justify-center">
                <X className="w-7 h-7 text-destructive" />
              </div>
              <h1 className="font-heading text-sm sm:text-base tracking-[0.3em] uppercase text-destructive">
                {isExpired ? "Pembayaran Kedaluwarsa" : "Pembayaran Ditolak / Dibatalkan"}
              </h1>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {isExpired
                  ? "Batas waktu pembayaran untuk pesanan ini telah habis (expired). Silakan buat pesanan baru jika masih ingin membeli."
                  : "Pembayaran Anda ditolak atau dibatalkan. Tidak ada dana yang terpotong."}
              </p>
            </div>
          )}

          {/* Rincian Pesanan Box */}
          <div className="border border-border p-4 sm:p-6 space-y-4 bg-card/40 rounded-lg">
            <div className="flex justify-between items-center text-sm border-b border-border/50 pb-3">
              <span className="text-muted-foreground text-xs uppercase tracking-wider">Nomor Pesanan</span>
              <span className="font-heading tracking-wide text-foreground font-medium">{orderNumber}</span>
            </div>

            {orderData && (
              <div className="flex justify-between items-center text-sm border-b border-border/50 pb-3">
                <span className="text-muted-foreground text-xs uppercase tracking-wider">Total Tagihan</span>
                <div className="flex items-center gap-2">
                  <span className="font-heading tracking-wide text-foreground font-semibold">
                    {formatPrice(orderData.total)}
                  </span>
                  <button
                    onClick={() => handleCopy(orderData.total.toString(), "total-tagihan")}
                    className="p-1 text-muted-foreground hover:text-foreground transition-colors"
                    title="Salin nominal total"
                  >
                    {copiedKey === "total-tagihan" ? (
                      <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-between items-center text-sm border-b border-border/50 pb-3">
              <span className="text-muted-foreground text-xs uppercase tracking-wider">Status Pembayaran</span>
              {isPaid && (
                <span className="px-2.5 py-1 text-[10px] tracking-[0.2em] uppercase bg-emerald-500/10 text-emerald-400 border border-emerald-500/40 font-medium">
                  Lunas
                </span>
              )}
              {isPending && (
                <span className="px-2.5 py-1 text-[10px] tracking-[0.2em] uppercase bg-amber-500/10 text-amber-400 border border-amber-500/40 font-medium flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
                  Belum Dibayar
                </span>
              )}
              {isCancelled && (
                <span className="px-2.5 py-1 text-[10px] tracking-[0.2em] uppercase bg-destructive/10 text-destructive border border-destructive/40 font-medium">
                  {isExpired ? "Kedaluwarsa" : "Ditolak / Dibatalkan"}
                </span>
              )}
            </div>

            {/* Metode Pembayaran Terdeteksi */}
            <div className="flex justify-between items-center text-sm border-b border-border/50 pb-3">
              <span className="text-muted-foreground text-xs uppercase tracking-wider">Metode Pembayaran</span>
              <span className="text-xs uppercase tracking-wider text-foreground font-mono">
                DOKU (Lokal &amp; Internasional)
              </span>
            </div>

            {/* Batas Waktu jika ada */}
            {orderData?.expiry_time && isPending && (
              <div className="flex justify-between items-center text-sm pt-1">
                <span className="text-muted-foreground text-xs uppercase tracking-wider flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  Batas Waktu Bayar
                </span>
                <span className="text-xs text-amber-400 font-mono font-medium">
                  {countdownText ? (
                    <span className="bg-amber-500/10 px-2 py-0.5 border border-amber-500/30">
                      Sisa: {countdownText}
                    </span>
                  ) : (
                    new Date(orderData.expiry_time).toLocaleDateString("id-ID", {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  )}
                </span>
              </div>
            )}
          </div>

          {/* PEMBAYARAN VIA DOKU PAYMENT GATEWAY OTOMATIS */}
          {isPending && isDokuGatewayUrl && orderData?.payment_proof_url && (
            <div className="space-y-6">
              <div className="border border-border/80 bg-gradient-to-b from-card/80 to-card/40 p-6 rounded-lg space-y-6 shadow-sm text-center">
                <div className="w-14 h-14 mx-auto rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
                  <CreditCard className="w-7 h-7" />
                </div>
                <div className="space-y-2">
                  <h3 className="font-heading text-base font-bold text-foreground tracking-wide">
                    DOKU Payment Gateway
                  </h3>
                  <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                    Pembayaran pesanan Anda diproses melalui DOKU Checkout Gateway. Klik tombol di bawah untuk melanjutkan atau menyelesaikan pembayaran Anda.
                  </p>
                </div>

                <div className="space-y-3 pt-2">
                  <a
                    href={orderData.payment_proof_url}
                    className="w-full py-3.5 text-xs tracking-[0.25em] uppercase bg-amber-500 text-black font-bold hover:bg-amber-400 transition-colors flex items-center justify-center gap-2 shadow-sm rounded-sm"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Lanjutkan Pembayaran di DOKU
                  </a>

                  <button
                    onClick={() => fetchOrder(true)}
                    disabled={checking}
                    className="w-full py-3 text-xs tracking-[0.2em] uppercase border border-border hover:border-foreground transition-colors flex items-center justify-center gap-2 text-foreground disabled:opacity-50 rounded-sm"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                    {checking ? "Memeriksa Status..." : "Cek Status Pembayaran"}
                  </button>
                </div>

                <div className="border border-amber-500/30 bg-amber-500/5 p-4 flex gap-3 items-start rounded-sm text-left">
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Status pembayaran akan otomatis terverifikasi setelah Anda menyelesaikan transaksi di DOKU. Anda juga dapat menekan tombol <strong>Cek Status Pembayaran</strong> di atas.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* DOKU DIRECT PAYMENT CARD (QRIS & ID) */}
          {isPending && !isDokuGatewayUrl && (
            <div className="space-y-6">
              {/* Profile Card Sesuai Gambar DOKU */}
              <div className="border border-border/80 bg-gradient-to-b from-card/80 to-card/40 p-4 sm:p-6 rounded-lg space-y-6 shadow-sm">
                {/* Header Profil Akun Penerima Dinamis sesuai Tab */}
                <div className="flex flex-col items-center text-center space-y-2 pb-4 border-b border-border/60">
                  <div className="w-14 h-14 rounded-full bg-secondary/80 border border-border flex items-center justify-center text-muted-foreground shadow-inner">
                    <User className="w-7 h-7" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="font-heading text-base font-bold text-foreground tracking-wide">
                      {activeTab === "international" ? "Muhammad Naufal Hanif Saputra" : "Yoke Pongky Trisutrisno"}
                    </h3>
                    <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Akun Terverifikasi</span>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground pt-1">
                    {activeTab === "international"
                      ? "Bank Mandiri — Transfer Internasional via Wise (Mancanegara / Luar Negeri)"
                      : "Akun Pembayaran Resmi DOKU e-Wallet & Virtual Account (Lokal Indonesia)"}
                  </p>
                </div>

                {/* 3 Tab Pilihan Pembayaran Langsung - Responsif Mobile & Desktop */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-1.5 bg-secondary/50 border border-border rounded-lg">
                  <button
                    type="button"
                    onClick={() => setActiveTab("local-qris")}
                    className={`py-3 px-3 text-xs font-semibold uppercase tracking-wider rounded-md transition-all flex items-center justify-center gap-2 ${
                      activeTab === "local-qris"
                        ? "bg-foreground text-background shadow-md font-bold"
                        : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                    }`}
                  >
                    <QrCode className="w-4 h-4 shrink-0" />
                    <span>Lokal (QRIS)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("local-va")}
                    className={`py-3 px-3 text-xs font-semibold uppercase tracking-wider rounded-md transition-all flex items-center justify-center gap-2 ${
                      activeTab === "local-va"
                        ? "bg-foreground text-background shadow-md font-bold"
                        : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                    }`}
                  >
                    <CreditCard className="w-4 h-4 shrink-0" />
                    <span>Lokal (VA / ID)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("international")}
                    className={`py-3 px-3 text-xs font-semibold uppercase tracking-wider rounded-md transition-all flex items-center justify-center gap-2 ${
                      activeTab === "international"
                        ? "bg-foreground text-background shadow-md font-bold"
                        : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                    }`}
                  >
                    <Globe className="w-4 h-4 shrink-0" />
                    <span>Mancanegara (Wise)</span>
                  </button>
                </div>

                {/* ===================== OPSI 1: LOKAL (QRIS DOKU) ===================== */}
                {activeTab === "local-qris" && (
                  <div className="space-y-5 text-center">
                    <div className="space-y-1">
                      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Scan &amp; Bayar Cepat (QRIS Nasional)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Mendukung DOKU e-Wallet, GoPay, OVO, Dana, ShopeePay, BCA, Mandiri, BRI, BNI &amp; seluruh aplikasi QRIS
                      </p>
                    </div>

                    {/* QR Code Container */}
                    <div className="relative inline-block mx-auto p-3 sm:p-4 bg-white rounded-xl shadow-lg border border-border/40 max-w-full">
                      <img
                        src="/doku-qris.png"
                        alt="QRIS DOKU Yoke Pongky Trisutrisno"
                        className="w-48 h-48 sm:w-64 sm:h-64 max-w-full object-contain mx-auto"
                      />
                      <div className="mt-2 text-[10px] text-zinc-600 font-mono tracking-wider font-semibold">
                        DOKU ID: 1208636329
                      </div>
                    </div>

                    {/* QR Actions */}
                    <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 sm:gap-3">
                      <a
                        href="/doku-qris.png"
                        download="qris-doku-rawtix.png"
                        className="w-full sm:w-auto px-4 py-2.5 text-xs uppercase tracking-wider border border-border hover:border-foreground bg-secondary/30 transition-colors flex items-center justify-center gap-2 text-foreground font-medium rounded-sm"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Unduh QR Code</span>
                      </a>
                      {orderData && (
                        <button
                          onClick={() => handleCopy(orderData.total.toString(), "copy-total-qris")}
                          className="w-full sm:w-auto px-4 py-2.5 text-xs uppercase tracking-wider border border-border hover:border-foreground bg-secondary/30 transition-colors flex items-center justify-center gap-2 text-foreground font-medium rounded-sm"
                        >
                          {copiedKey === "copy-total-qris" ? (
                            <>
                              <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Nominal Tersalin</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Salin Nominal Tagihan</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {/* Petunjuk QRIS */}
                    <div className="bg-secondary/20 border border-border/60 p-4 rounded text-left space-y-2">
                      <p className="text-xs font-semibold text-foreground tracking-wide uppercase">
                        Cara Pembayaran QRIS:
                      </p>
                      <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal list-inside leading-relaxed">
                        <li>Buka aplikasi <strong>DOKU</strong> atau e-Wallet / Mobile Banking pilihan Anda.</li>
                        <li>Pilih menu <strong>Scan / Bayar QRIS</strong>.</li>
                        <li>Arahkan kamera ke kode QR di atas (atau unggah dari galeri bila diunduh).</li>
                        <li>
                          Pastikan nama penerima: <strong className="text-foreground">Yoke Pongky Trisutrisno</strong> dan total tagihan: <strong className="text-foreground">{formatPrice(orderData?.total || 0)}</strong>.
                        </li>
                        <li>Selesaikan transaksi dan unggah bukti transfer di bawah ini.</li>
                      </ol>
                    </div>
                  </div>
                )}

                {/* ===================== OPSI 2: LOKAL (DOKU ID / VIRTUAL ACCOUNT) ===================== */}
                {activeTab === "local-va" && (
                  <div className="space-y-5">
                    <div className="bg-background border-2 border-amber-500/40 p-4 sm:p-5 rounded-lg space-y-3 shadow-md">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-amber-400">
                          Nomor DOKU ID (Virtual Account)
                        </span>
                        <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                          Diverifikasi
                        </span>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-secondary/30 p-3.5 rounded border border-border">
                        <div>
                          <p className="text-[10px] uppercase text-muted-foreground tracking-wider">Nomor Rekening / ID</p>
                          <p className="font-mono text-xl sm:text-2xl font-bold text-foreground tracking-wider">
                            1208636329
                          </p>
                        </div>
                        <button
                          onClick={() => handleCopy("1208636329", "doku-id")}
                          className="w-full sm:w-auto px-4 py-2.5 text-xs font-bold uppercase tracking-wider bg-foreground text-background hover:bg-foreground/90 transition-colors flex items-center justify-center gap-1.5 rounded-sm shrink-0"
                        >
                          {copiedKey === "doku-id" ? (
                            <>
                              <CheckCheck className="w-4 h-4 text-emerald-600" />
                              <span>Tersalin!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-4 h-4" />
                              <span>Salin ID</span>
                            </>
                          )}
                        </button>
                      </div>

                      <div className="flex justify-between items-center text-xs pt-1 text-muted-foreground">
                        <span>Nama Pemilik Rekening:</span>
                        <strong className="text-foreground font-semibold">Yoke Pongky Trisutrisno</strong>
                      </div>
                    </div>

                    {/* Petunjuk Transfer ID */}
                    <div className="bg-secondary/20 border border-border/60 p-4 rounded text-left space-y-3">
                      <p className="text-xs font-semibold text-foreground tracking-wide uppercase">
                        Petunjuk Transfer ke DOKU ID:
                      </p>
                      <div className="space-y-2.5 text-xs text-muted-foreground leading-relaxed">
                        <div className="border-l-2 border-foreground/40 pl-3">
                          <strong className="text-foreground block mb-0.5">1. Dari Aplikasi DOKU:</strong>
                          Menu Transfer &gt; Ke DOKU ID &gt; Masukkan <strong>1208636329</strong> &gt; Masukkan nominal tagihan.
                        </div>
                        <div className="border-l-2 border-foreground/40 pl-3">
                          <strong className="text-foreground block mb-0.5">2. Dari Mobile Banking Bank Lain (BCA, Mandiri, BRI, dll):</strong>
                          Menu Transfer &gt; Virtual Account / Top Up DOKU Wallet &gt; Masukkan nomor <strong>1208636329</strong> &gt; Konfirmasi nama penerima <strong>Yoke Pongky Trisutrisno</strong>.
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ===================== OPSI 3: MANCANEGARA / INTERNASIONAL (WISE -> BANK MANDIRI) ===================== */}
                {activeTab === "international" && (
                  <div className="space-y-6">
                    {/* Visual Card Bank Mandiri Resmi */}
                    <div className="relative overflow-hidden rounded-xl p-5 sm:p-6 bg-gradient-to-br from-[#0c2340] via-[#003b70] to-[#005a9c] text-white shadow-xl border border-sky-400/30">
                      <div className="absolute -right-10 -bottom-10 w-44 h-44 rounded-full bg-amber-400/10 pointer-events-none" />
                      <div className="absolute -left-6 -top-6 w-28 h-28 rounded-full bg-white/5 pointer-events-none" />

                      <div className="relative z-10 flex flex-col justify-between min-h-[190px] space-y-4">
                        {/* Header Kartu Bank Mandiri */}
                        <div className="flex items-start justify-between">
                          <div className="space-y-0.5">
                            <span className="text-[10px] uppercase tracking-[0.25em] font-medium text-amber-300">
                              Official Bank Account
                            </span>
                            <h4 className="font-heading font-bold text-lg sm:text-xl text-white tracking-wide flex items-center gap-2">
                              <Building2 className="w-5 h-5 text-amber-400" />
                              BANK MANDIRI
                            </h4>
                          </div>
                          <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider bg-amber-400/20 text-amber-300 border border-amber-300/40 px-2.5 py-1 rounded-full">
                            Indonesia (IDR)
                          </span>
                        </div>

                        {/* Nomor Rekening Mandiri */}
                        <div className="py-1">
                          <p className="text-[10px] uppercase tracking-wider text-sky-200/80 mb-1">
                            Nomor Rekening Mandiri / Account Number
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-mono text-lg sm:text-2xl font-bold tracking-[0.1em] text-white">
                              1290016512671
                            </p>
                            <button
                              type="button"
                              onClick={() => handleCopy("1290016512671", "mandiri-acc-number")}
                              className="px-3 py-1.5 text-xs font-semibold bg-white/20 hover:bg-white/30 backdrop-blur-sm transition-colors rounded border border-white/30 flex items-center gap-1.5 shrink-0"
                              title="Salin Nomor Rekening"
                            >
                              {copiedKey === "mandiri-acc-number" ? (
                                <>
                                  <CheckCheck className="w-3.5 h-3.5 text-emerald-300" />
                                  <span>Tersalin!</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Salin Rekening</span>
                                </>
                              )}
                            </button>
                          </div>
                          <p className="text-[10px] text-sky-200/60 mt-1">Format dengan tanda minus: 129-00-1651267-1</p>
                        </div>

                        {/* Nama Pemilik Rekening */}
                        <div className="flex flex-wrap items-end justify-between text-xs pt-3 border-t border-white/15 gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-[9px] uppercase tracking-wider text-sky-200/80">
                              Nama Pemilik Rekening / Beneficiary Name
                            </p>
                            <p className="font-semibold tracking-wide uppercase text-xs sm:text-sm text-white">
                              MUHAMMAD NAUFAL HANIF SAPUTRA
                            </p>
                            <p className="text-[10px] text-sky-200/70">KCP Jakarta Cilandak 12903</p>
                          </div>
                          <div className="shrink-0 text-right">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-sky-100 bg-white/10 px-2 py-0.5 rounded border border-white/20">
                              SWIFT: BMRIIDJA
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Tombol Utama Direct Wise Transfer */}
                    <div className="p-4 sm:p-5 bg-gradient-to-r from-emerald-500/10 via-emerald-500/5 to-transparent border-2 border-emerald-500/40 rounded-xl space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <span className="text-[10px] uppercase tracking-[0.2em] font-bold text-emerald-400 block mb-1">
                            Langkah 1: Bayar Menggunakan Wise
                          </span>
                          <h5 className="font-heading font-semibold text-sm text-foreground">
                            Kirim Uang dari Luar Negeri via Wise (Bisa Pakai Kartu Debit/Kredit)
                          </h5>
                          <p className="text-xs text-muted-foreground mt-1">
                            Klik tombol hijau di bawah untuk langsung membuka formulir pengiriman uang Wise ke Indonesia.
                          </p>
                        </div>
                      </div>

                      <a
                        href="https://wise.com/send#?sessionId=889745fd-ab7d-46fe-a054-4b42b370f792"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-3.5 px-4 text-xs sm:text-sm font-bold uppercase tracking-wider bg-[#22c55e] hover:bg-[#16a34a] text-white rounded-lg flex items-center justify-center gap-2 transition-all shadow-lg hover:shadow-emerald-500/20"
                      >
                        <span>Send Money to Indonesia / IDR</span>
                        <ArrowUpRight className="w-4 h-4" />
                      </a>
                    </div>

                    {/* Rincian Data Penerima Bank Mandiri */}
                    <div className="bg-background border border-border p-4 rounded-lg space-y-3">
                      <div className="flex items-center justify-between border-b border-border/60 pb-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-foreground">
                          Langkah 2: Salin Data Rekening Tujuan ke Wise
                        </span>
                        <span className="text-[10px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded uppercase font-medium">
                          Verified
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        {/* Bank Name */}
                        <div className="p-3 bg-secondary/30 rounded border border-border/70 space-y-1">
                          <span className="text-muted-foreground text-[10px] uppercase block">Bank Name</span>
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-foreground">Bank Mandiri</span>
                            <button
                              type="button"
                              onClick={() => handleCopy("Bank Mandiri", "mandiri-bank-name")}
                              className="text-xs text-muted-foreground hover:text-foreground p-1"
                              title="Salin Nama Bank"
                            >
                              {copiedKey === "mandiri-bank-name" ? (
                                <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Account Number */}
                        <div className="p-3 bg-secondary/30 rounded border border-border/70 space-y-1">
                          <span className="text-muted-foreground text-[10px] uppercase block">Account Number</span>
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-bold text-sm text-foreground">1290016512671</span>
                            <button
                              type="button"
                              onClick={() => handleCopy("1290016512671", "mandiri-acc-quick")}
                              className="text-xs text-muted-foreground hover:text-foreground p-1"
                              title="Salin Nomor Rekening"
                            >
                              {copiedKey === "mandiri-acc-quick" ? (
                                <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Account Holder Name */}
                        <div className="p-3 bg-secondary/30 rounded border border-border/70 space-y-1">
                          <span className="text-muted-foreground text-[10px] uppercase block">Account Holder Name</span>
                          <div className="flex items-center justify-between">
                            <span className="font-medium text-foreground truncate">MUHAMMAD NAUFAL HANIF SAPUTRA</span>
                            <button
                              type="button"
                              onClick={() => handleCopy("MUHAMMAD NAUFAL HANIF SAPUTRA", "mandiri-acc-name")}
                              className="text-xs text-muted-foreground hover:text-foreground p-1"
                              title="Salin Nama Pemilik"
                            >
                              {copiedKey === "mandiri-acc-name" ? (
                                <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* SWIFT Code */}
                        <div className="p-3 bg-secondary/30 rounded border border-border/70 space-y-1">
                          <span className="text-muted-foreground text-[10px] uppercase block">SWIFT / BIC Code</span>
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-bold text-foreground">BMRIIDJA</span>
                            <button
                              type="button"
                              onClick={() => handleCopy("BMRIIDJA", "mandiri-swift")}
                              className="text-xs text-muted-foreground hover:text-foreground p-1"
                              title="Salin SWIFT Code"
                            >
                              {copiedKey === "mandiri-swift" ? (
                                <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Panduan Tutorial Lengkap Step-by-Step */}
                    <div className="bg-secondary/20 border border-border/80 p-4 rounded-lg space-y-3 text-left">
                      <div className="flex items-center gap-2 text-foreground font-semibold text-xs uppercase tracking-wide">
                        <Globe className="w-4 h-4 text-emerald-400" />
                        <span>Tutorial Pembayaran Internasional via Wise (Langkah Demi Langkah):</span>
                      </div>
                      <ol className="text-xs text-muted-foreground space-y-2 list-decimal list-inside leading-relaxed">
                        <li>
                          <strong>Buka Wise:</strong> Klik tombol hijau <strong className="text-foreground">"Send Money to Indonesia / IDR"</strong> di atas.
                        </li>
                        <li>
                          <strong>Atur Nominal:</strong> Masukkan jumlah tagihan Anda sebesar <strong className="text-foreground">{formatPrice(orderData?.total || 0)}</strong> pada kolom penerima (Recipient gets IDR).
                        </li>
                        <li>
                          <strong>Pilih Penerima (Recipient):</strong> Klik <strong>"Add recipient"</strong> &gt; pilih <strong>"Someone else"</strong>.
                        </li>
                        <li>
                          <strong>Masukkan Data Bank Mandiri:</strong>
                          <ul className="list-disc list-inside pl-4 pt-1 space-y-1">
                            <li>Bank: <strong>Bank Mandiri</strong></li>
                            <li>Nomor Rekening: <strong>1290016512671</strong></li>
                            <li>Nama Pemilik: <strong>MUHAMMAD NAUFAL HANIF SAPUTRA</strong></li>
                          </ul>
                        </li>
                        <li>
                          <strong>Bayar dengan Kartu Anda:</strong> Di langkah terakhir (Pay), pilih pembayaran menggunakan <strong>Kartu Debit/Kredit (Visa / Mastercard)</strong> atau rekening bank luar negeri Anda.
                        </li>
                        <li>
                          <strong>Unggah Bukti:</strong> Setelah transfer berhasil, ambil tangkapan layar (screenshot) bukti transfer lalu unggah pada form di bawah ini agar pesanan segera dikirim.
                        </li>
                      </ol>
                    </div>
                  </div>
                )}
              </div>

              {/* SECTION: UPLOAD BUKTI PEMBAYARAN */}
              <div className="border border-border p-4 sm:p-6 rounded-lg bg-card/50 space-y-4">
                <div className="flex items-center justify-between border-b border-border/60 pb-3">
                  <div className="flex items-center gap-2">
                    <UploadCloud className="w-4 h-4 text-foreground" />
                    <h3 className="text-xs font-heading tracking-[0.2em] uppercase font-semibold text-foreground">
                      Unggah Bukti Transfer
                    </h3>
                  </div>
                  {hasSubmittedProof && (
                    <span className="px-2 py-0.5 text-[10px] tracking-wider uppercase bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 rounded font-medium">
                      Sudah Diunggah
                    </span>
                  )}
                </div>

                {hasSubmittedProof && orderData?.payment_proof_url && (
                  <div className="bg-emerald-500/10 border border-emerald-500/30 p-4 rounded space-y-2 text-xs">
                    <div className="flex items-center gap-2 text-emerald-400 font-semibold">
                      <Check className="w-4 h-4" />
                      <span>Bukti pembayaran berhasil tersimpan!</span>
                    </div>
                    <p className="text-muted-foreground leading-relaxed">
                      Admin RAWTIX sedang memverifikasi pembayaran Anda. Anda juga dapat melihat bukti yang diunggah di bawah.
                    </p>
                    <div className="pt-2">
                      <a
                        href={orderData.payment_proof_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-foreground font-medium underline underline-offset-4 hover:text-emerald-400"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        Lihat Bukti yang Telah Diunggah ↗
                      </a>
                    </div>
                  </div>
                )}

                <div className="space-y-3">
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleFileChange}
                    accept="image/png, image/jpeg, image/jpg, image/webp"
                    className="hidden"
                  />

                  {proofPreview ? (
                    <div className="space-y-3">
                      <div className="relative border border-border rounded p-2 bg-background flex items-center gap-3">
                        <img
                          src={proofPreview}
                          alt="Preview Bukti"
                          className="w-16 h-16 object-cover rounded border border-border"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-foreground truncate">{proofFile?.name}</p>
                          <p className="text-[10px] text-muted-foreground">
                            {((proofFile?.size || 0) / 1024).toFixed(1)} KB
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setProofFile(null);
                            setProofPreview(null);
                          }}
                          className="p-1 text-muted-foreground hover:text-destructive"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleUploadProof}
                        disabled={uploadingProof}
                        className="w-full py-3 text-xs tracking-[0.2em] uppercase bg-foreground text-background font-bold hover:bg-foreground/90 transition-colors flex items-center justify-center gap-2 disabled:opacity-50 rounded-sm"
                      >
                        {uploadingProof ? (
                          <>
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Mengunggah Bukti...</span>
                          </>
                        ) : (
                          <>
                            <UploadCloud className="w-4 h-4" />
                            <span>Kirim Bukti Pembayaran</span>
                          </>
                        )}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full py-6 border-2 border-dashed border-border/80 hover:border-foreground/80 rounded-lg bg-secondary/10 flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer group"
                    >
                      <UploadCloud className="w-6 h-6 text-muted-foreground group-hover:text-foreground transition-colors" />
                      <p className="text-xs font-medium text-foreground">
                        {hasSubmittedProof ? "Unggah Bukti Baru (Opsional)" : "Pilih File Bukti Transfer"}
                      </p>
                      <p className="text-[10px] text-muted-foreground">Format JPG, PNG, atau WEBP (Maksimal 5MB)</p>
                    </button>
                  )}
                </div>
              </div>

              {/* ACTION BUTTONS: WHATSAPP KONFIRMASI & CEK STATUS */}
              <div className="space-y-3 pt-2">
                {/* 1. Tombol Konfirmasi WhatsApp Admin */}
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-3.5 text-xs tracking-[0.2em] uppercase bg-[#25D366] text-white font-bold hover:bg-[#20ba5a] transition-all flex items-center justify-center gap-2 rounded-sm shadow-md"
                >
                  <MessageCircle className="w-4 h-4" />
                  Konfirmasi via WhatsApp (+62 857-1963-6329)
                </a>

                {/* 2. Cek Status Pembayaran */}
                <button
                  onClick={() => fetchOrder(true)}
                  disabled={checking}
                  className="w-full py-3 text-xs tracking-[0.2em] uppercase border border-border hover:border-foreground transition-colors flex items-center justify-center gap-2 text-foreground disabled:opacity-50 rounded-sm"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                  {checking ? "Memeriksa Status..." : "Cek Status Pembayaran"}
                </button>
              </div>

              {/* Notice Banner Keamanan */}
              <div className="border border-amber-500/30 bg-amber-500/5 p-4 flex gap-3 items-start rounded-sm">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Setelah melakukan transfer, silakan lampirkan bukti pembayaran melalui formulir upload di atas atau kirimkan via WhatsApp untuk verifikasi cepat oleh tim RAWTIX.
                </p>
              </div>
            </div>
          )}

          {/* Tombol aksi jika status sudah dibatalkan atau lunas */}
          {isPaid && (
            <div className="space-y-3 text-center">
              <Link
                to="/shop"
                className="block w-full py-3.5 text-xs tracking-[0.25em] uppercase bg-foreground text-background font-medium hover:bg-foreground/90 transition-colors rounded-sm"
              >
                Lanjut Belanja
              </Link>
            </div>
          )}

          {isCancelled && (
            <div className="space-y-3 text-center">
              <Link
                to="/shop"
                className="block w-full py-3.5 text-xs tracking-[0.25em] uppercase bg-foreground text-background font-medium hover:bg-foreground/90 transition-colors rounded-sm"
              >
                Pesan Ulang / Belanja Lagi
              </Link>
              <button
                onClick={() => fetchOrder(true)}
                disabled={checking}
                className="w-full py-3 text-xs tracking-[0.2em] uppercase border border-border hover:border-foreground transition-colors flex items-center justify-center gap-2 text-muted-foreground hover:text-foreground disabled:opacity-50 rounded-sm"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                {checking ? "Memeriksa..." : "Periksa Status Ulang"}
              </button>
            </div>
          )}

          {/* Bantuan WhatsApp */}
          <p className="text-xs text-muted-foreground text-center pt-2">
            Butuh bantuan terkait pembayaran? Hubungi kami via{" "}
            <a
              href="https://wa.me/6285719636329"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground hover:text-muted-foreground transition-colors border-b border-foreground/30 font-medium"
            >
              WhatsApp (+62 857-1963-6329)
            </a>
          </p>
        </div>
      </main>
      <Footer />
    </div>
  );
}
