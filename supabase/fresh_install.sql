-- =============================================================================
-- RAWTIX — Complete Fresh Install Schema + Clean Signature Catalogue
-- Jalankan SEKALI di Supabase SQL Editor pada Project Baru (Free Plan).
-- Mencakup seluruh schema, RLS, RBAC (Owner > Admin), RPC Functions,
-- Storage Buckets, Shipping Rates, dan 11 Produk Signature Catalogue
-- dengan gambar WebP statis (/catalogue/artboard-*.webp -> 0 KB Egress Supabase).
-- =============================================================================

-- =============================================================================
-- 1. ENUMS
-- =============================================================================
CREATE TYPE public.product_status AS ENUM (
  'active',
  'sold_out',
  'preorder',
  'draft',
  'coming_soon'
);

CREATE TYPE public.order_status AS ENUM (
  'pending',
  'paid',
  'processing',
  'shipped',
  'delivered',
  'cancelled'
);

CREATE TYPE public.app_role AS ENUM ('admin', 'owner');

-- =============================================================================
-- 2. TRIGGER HELPER
-- =============================================================================
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- =============================================================================
-- 3. USER ROLES & RBAC (Owner > Admin)
-- =============================================================================
CREATE TABLE public.user_roles (
  id      UUID     NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID     NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role    app_role NOT NULL,
  UNIQUE (user_id, role)
);

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND (
        role = _role
        OR (role = 'owner' AND _role = 'admin')
      )
  );
$$;

CREATE POLICY "Admins can read roles"
  ON public.user_roles FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can read own role"
  ON public.user_roles FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "Owners can manage roles"
  ON public.user_roles FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'owner'))
  WITH CHECK (public.has_role(auth.uid(), 'owner'));

-- =============================================================================
-- 4. TABLES
-- =============================================================================

-- categories
CREATE TABLE public.categories (
  id         UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name       TEXT        NOT NULL,
  slug       TEXT        NOT NULL UNIQUE,
  sort_order INTEGER     NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Categories are publicly readable"
  ON public.categories FOR SELECT USING (true);

CREATE POLICY "Admins can insert categories"
  ON public.categories FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update categories"
  ON public.categories FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can delete categories"
  ON public.categories FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- products
CREATE TABLE public.products (
  id                      UUID           NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name                    TEXT           NOT NULL,
  slug                    TEXT           NOT NULL UNIQUE,
  description             TEXT,
  price                   INTEGER        NOT NULL DEFAULT 0,
  category_id             UUID           REFERENCES public.categories(id) ON DELETE SET NULL,
  status                  product_status NOT NULL DEFAULT 'draft',
  preorder_estimated_date DATE,
  featured                BOOLEAN        NOT NULL DEFAULT false,
  sort_order              INTEGER        NOT NULL DEFAULT 0,
  created_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ    NOT NULL DEFAULT now()
);

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER update_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE POLICY "Active products are publicly readable"
  ON public.products FOR SELECT
  USING (status != 'draft');

CREATE POLICY "Admins can view all products"
  ON public.products FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can insert products"
  ON public.products FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update products"
  ON public.products FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can delete products"
  ON public.products FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- product_images
CREATE TABLE public.product_images (
  id         UUID    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  product_id UUID    NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  url        TEXT    NOT NULL,
  alt_text   TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Product images are publicly readable"
  ON public.product_images FOR SELECT USING (true);

CREATE POLICY "Admins can insert images"
  ON public.product_images FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update images"
  ON public.product_images FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can delete images"
  ON public.product_images FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- product_variants
CREATE TABLE public.product_variants (
  id         UUID    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  product_id UUID    NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  size       TEXT    NOT NULL,
  stock      INTEGER NOT NULL DEFAULT 0,
  sku        TEXT
);

ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Product variants are publicly readable"
  ON public.product_variants FOR SELECT USING (true);

CREATE POLICY "Admins can insert variants"
  ON public.product_variants FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update variants"
  ON public.product_variants FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can delete variants"
  ON public.product_variants FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- orders
CREATE TABLE public.orders (
  id                         UUID         NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  order_number               TEXT         NOT NULL UNIQUE,
  email                      TEXT         NOT NULL,
  phone                      TEXT,
  customer_name              TEXT         NOT NULL,
  address                    TEXT         NOT NULL,
  province                   TEXT         NOT NULL,
  city                       TEXT         NOT NULL,
  district                   TEXT,
  postal_code                TEXT         NOT NULL,
  street_address             TEXT,
  address_detail             TEXT,
  special_instructions       TEXT,
  subtotal                   INTEGER      NOT NULL DEFAULT 0,
  shipping_cost              INTEGER      NOT NULL DEFAULT 0,
  total                      INTEGER      NOT NULL DEFAULT 0,
  status                     order_status NOT NULL DEFAULT 'pending',
  payment_method             TEXT,
  payment_reference          TEXT,
  payment_proof_url          TEXT,
  payment_proof_submitted_at TIMESTAMPTZ,
  shipping_method_name       TEXT,
  shipping_tracking          TEXT,
  created_at                 TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ  NOT NULL DEFAULT now()
);

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER update_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE POLICY "Orders are not publicly accessible"
  ON public.orders FOR SELECT USING (false);

CREATE POLICY "Anyone can create orders"
  ON public.orders FOR INSERT WITH CHECK (true);

CREATE POLICY "Admins can view all orders"
  ON public.orders FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update orders"
  ON public.orders FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- order_items
CREATE TABLE public.order_items (
  id           UUID    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  order_id     UUID    NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id   UUID    REFERENCES public.products(id) ON DELETE SET NULL,
  variant_id   UUID    REFERENCES public.product_variants(id) ON DELETE SET NULL,
  product_name TEXT    NOT NULL,
  size         TEXT    NOT NULL,
  price        INTEGER NOT NULL,
  quantity     INTEGER NOT NULL DEFAULT 1
);

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Order items are not publicly accessible"
  ON public.order_items FOR SELECT USING (false);

CREATE POLICY "Anyone can create order items"
  ON public.order_items FOR INSERT WITH CHECK (true);

CREATE POLICY "Admins can view all order items"
  ON public.order_items FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- order_stock_movements (idempotent inventory tracking)
CREATE TABLE public.order_stock_movements (
  order_id      UUID        NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  variant_id    UUID        NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
  movement_type TEXT        NOT NULL CHECK (movement_type IN ('debit', 'credit')),
  quantity      INTEGER     NOT NULL CHECK (quantity > 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, variant_id, movement_type)
);

-- order_notifications
CREATE TABLE public.order_notifications (
  id         UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  order_id   UUID        NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event_type TEXT        NOT NULL,
  channel    TEXT        NOT NULL DEFAULT 'email',
  status     TEXT        NOT NULL DEFAULT 'pending',
  metadata   JSONB       NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.order_notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Notifications not publicly accessible"
  ON public.order_notifications FOR SELECT USING (false);

CREATE POLICY "Anyone can create notifications"
  ON public.order_notifications FOR INSERT WITH CHECK (true);

CREATE POLICY "Admins can view all notifications"
  ON public.order_notifications FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- shipping_rates
CREATE TABLE public.shipping_rates (
  id         UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name       TEXT        NOT NULL,
  price      INTEGER     NOT NULL DEFAULT 0,
  is_default BOOLEAN     NOT NULL DEFAULT false,
  active     BOOLEAN     NOT NULL DEFAULT true,
  sort_order INTEGER     NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shipping_rates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shipping rates are publicly readable"
  ON public.shipping_rates FOR SELECT USING (true);

CREATE POLICY "Admins can insert shipping rates"
  ON public.shipping_rates FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can update shipping rates"
  ON public.shipping_rates FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins can delete shipping rates"
  ON public.shipping_rates FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- newsletter_subscribers
CREATE TABLE public.newsletter_subscribers (
  id            UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  email         TEXT        NOT NULL UNIQUE,
  subscribed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.newsletter_subscribers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can subscribe"
  ON public.newsletter_subscribers FOR INSERT
  WITH CHECK (email IS NOT NULL AND length(email) > 0 AND length(email) < 256);

-- site_settings
CREATE TABLE public.site_settings (
  key        text        PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz DEFAULT now(),
  updated_by uuid        REFERENCES auth.users(id)
);

ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can view site settings"
  ON public.site_settings FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Owners can manage site settings"
  ON public.site_settings FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'owner'))
  WITH CHECK (public.has_role(auth.uid(), 'owner'));

-- user_logs
CREATE TABLE public.user_logs (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  user_email  text        NOT NULL,
  role        app_role    NOT NULL,
  action      text        NOT NULL,
  entity      text        NOT NULL,
  description text,
  details     jsonb       DEFAULT '{}'::jsonb,
  created_at  timestamptz DEFAULT now()
);

ALTER TABLE public.user_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "User logs read policy by role"
  ON public.user_logs FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'owner')
    OR (public.has_role(auth.uid(), 'admin') AND role = 'admin')
  );

CREATE POLICY "Staff can insert user logs"
  ON public.user_logs FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- =============================================================================
-- 5. INDEXES
-- =============================================================================
CREATE INDEX idx_categories_slug                 ON public.categories (slug);
CREATE INDEX idx_categories_sort_order           ON public.categories (sort_order);
CREATE INDEX idx_products_status                 ON public.products (status);
CREATE INDEX idx_products_slug                   ON public.products (slug);
CREATE INDEX idx_products_category_id            ON public.products (category_id);
CREATE INDEX idx_products_sort_order             ON public.products (sort_order);
CREATE INDEX idx_products_featured               ON public.products (featured) WHERE featured = true;
CREATE INDEX idx_product_images_product_id       ON public.product_images (product_id);
CREATE INDEX idx_product_images_primary          ON public.product_images (product_id, is_primary) WHERE is_primary = true;
CREATE INDEX idx_product_variants_product_id     ON public.product_variants (product_id);
CREATE INDEX idx_orders_status                   ON public.orders (status);
CREATE INDEX idx_orders_created_at               ON public.orders (created_at DESC);
CREATE INDEX idx_orders_order_number             ON public.orders (order_number);
CREATE INDEX idx_orders_email                    ON public.orders (email);
CREATE INDEX idx_order_items_order_id            ON public.order_items (order_id);
CREATE INDEX idx_order_items_variant_id          ON public.order_items (variant_id);
CREATE INDEX idx_order_stock_movements_variant   ON public.order_stock_movements (variant_id);
CREATE INDEX idx_order_notifications_order_id    ON public.order_notifications (order_id);
CREATE INDEX idx_shipping_rates_active           ON public.shipping_rates (active, sort_order);
CREATE INDEX idx_user_roles_user_id              ON public.user_roles (user_id);
CREATE INDEX idx_newsletter_email                ON public.newsletter_subscribers (email);

-- =============================================================================
-- 6. SECURITY DEFINER FUNCTIONS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.create_guest_order(
  p_order_number         text,
  p_email                text,
  p_phone                text,
  p_customer_name        text,
  p_address              text,
  p_city                 text,
  p_province             text,
  p_district             text,
  p_postal_code          text,
  p_street_address       text,
  p_address_detail       text,
  p_special_instructions text,
  p_shipping_method_name text,
  p_subtotal             int,
  p_shipping_cost        int,
  p_total                int,
  p_items                jsonb
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_item     jsonb;
BEGIN
  INSERT INTO orders (
    order_number, email, phone, customer_name,
    address, city, province, district, postal_code,
    street_address, address_detail, special_instructions,
    shipping_method_name, subtotal, shipping_cost, total, status
  ) VALUES (
    p_order_number, p_email, p_phone, p_customer_name,
    p_address, p_city, p_province,
    NULLIF(p_district, ''), p_postal_code,
    NULLIF(p_street_address, ''), NULLIF(p_address_detail, ''),
    NULLIF(p_special_instructions, ''), NULLIF(p_shipping_method_name, ''),
    p_subtotal, p_shipping_cost, p_total, 'pending'
  ) RETURNING id INTO v_order_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    INSERT INTO order_items (
      order_id, product_id, variant_id,
      product_name, size, price, quantity
    ) VALUES (
      v_order_id,
      (v_item->>'product_id')::uuid,
      (v_item->>'variant_id')::uuid,
      v_item->>'product_name',
      v_item->>'size',
      (v_item->>'price')::int,
      (v_item->>'quantity')::int
    );
  END LOOP;

  INSERT INTO order_notifications (order_id, event_type, channel, status)
  VALUES (v_order_id, 'order_created', 'email', 'pending');

  RETURN json_build_object('id', v_order_id, 'order_number', p_order_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.lookup_order(p_order_number text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  result     json;
BEGIN
  SELECT id INTO v_order_id
  FROM orders
  WHERE order_number = p_order_number;

  IF v_order_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT json_build_object(
    'id',                         o.id,
    'order_number',               o.order_number,
    'customer_name',              o.customer_name,
    'email',                      o.email,
    'total',                      o.total,
    'subtotal',                   o.subtotal,
    'shipping_cost',              o.shipping_cost,
    'shipping_method_name',       o.shipping_method_name,
    'status',                     o.status,
    'payment_method',             o.payment_method,
    'payment_proof_url',          o.payment_proof_url,
    'payment_proof_submitted_at', o.payment_proof_submitted_at,
    'created_at',                 o.created_at,
    'items', (
      SELECT json_agg(
        json_build_object(
          'id',           oi.id,
          'product_name', oi.product_name,
          'size',         oi.size,
          'price',        oi.price,
          'quantity',     oi.quantity
        ) ORDER BY oi.id
      )
      FROM order_items oi
      WHERE oi.order_id = o.id
    )
  ) INTO result
  FROM orders o
  WHERE o.id = v_order_id;

  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.lookup_orders_by_email(p_email text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN (
    SELECT COALESCE(
      json_agg(
        json_build_object(
          'id', o.id,
          'order_number', o.order_number,
          'customer_name', o.customer_name,
          'email', o.email,
          'total', o.total,
          'subtotal', o.subtotal,
          'shipping_cost', o.shipping_cost,
          'shipping_method_name', o.shipping_method_name,
          'status', o.status,
          'payment_method', o.payment_method,
          'payment_proof_url', o.payment_proof_url,
          'created_at', o.created_at,
          'items', (
            SELECT COALESCE(
              json_agg(
                json_build_object(
                  'id', oi.id,
                  'product_name', oi.product_name,
                  'size', oi.size,
                  'price', oi.price,
                  'quantity', oi.quantity
                )
              ), '[]'::json
            )
            FROM order_items oi
            WHERE oi.order_id = o.id
          )
        ) ORDER BY o.created_at DESC
      ), '[]'::json
    )
    FROM orders o
    WHERE LOWER(o.email) = LOWER(p_email)
    LIMIT 20
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_order_payment_proof(
  p_order_number text,
  p_proof_url    text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_status   order_status;
BEGIN
  SELECT id, status INTO v_order_id, v_status
  FROM orders
  WHERE order_number = p_order_number;

  IF v_order_id IS NULL THEN
    RETURN false;
  END IF;

  IF v_status != 'pending' THEN
    RETURN false;
  END IF;

  UPDATE orders
  SET payment_proof_url          = p_proof_url,
      payment_proof_submitted_at = now(),
      payment_method             = 'transfer_bca',
      updated_at                 = now()
  WHERE id = v_order_id;

  INSERT INTO order_notifications (order_id, event_type, channel, status)
  VALUES (v_order_id, 'payment_proof_submitted', 'email', 'pending');

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_order_payment_status(
  p_order_number   text,
  p_status         order_status,
  p_payment_method text DEFAULT NULL,
  p_snap_token     text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id    uuid;
  v_prev_status order_status;
  v_item        record;
BEGIN
  SELECT id, status INTO v_order_id, v_prev_status
  FROM orders
  WHERE order_number = p_order_number;

  IF v_order_id IS NULL THEN
    RETURN false;
  END IF;

  IF v_prev_status IN ('paid', 'processing', 'shipped', 'delivered')
     AND p_status IN ('pending', 'cancelled') THEN
    RETURN true;
  END IF;

  IF v_prev_status = 'cancelled' AND p_status = 'pending' THEN
    RETURN true;
  END IF;

  IF v_prev_status = p_status THEN
    UPDATE orders
    SET
      payment_method    = COALESCE(NULLIF(p_payment_method, ''), payment_method),
      payment_reference = COALESCE(NULLIF(p_snap_token, ''), payment_reference),
      updated_at        = now()
    WHERE id = v_order_id;
    RETURN true;
  END IF;

  UPDATE orders
  SET
    status            = p_status,
    payment_method    = COALESCE(NULLIF(p_payment_method, ''), payment_method),
    payment_reference = COALESCE(NULLIF(p_snap_token, ''), payment_reference),
    updated_at        = now()
  WHERE id = v_order_id;

  IF p_status = 'paid' AND v_prev_status = 'pending' THEN
    FOR v_item IN
      SELECT oi.variant_id, oi.quantity
      FROM order_items oi
      WHERE oi.order_id = v_order_id AND oi.variant_id IS NOT NULL
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM order_stock_movements m
        WHERE m.order_id = v_order_id
          AND m.variant_id = v_item.variant_id
          AND m.movement_type = 'debit'
      ) THEN
        UPDATE product_variants
        SET stock = GREATEST(0, stock - v_item.quantity)
        WHERE id = v_item.variant_id;

        INSERT INTO order_stock_movements (
          order_id, variant_id, movement_type, quantity
        ) VALUES (
          v_order_id, v_item.variant_id, 'debit', v_item.quantity
        );
      END IF;
    END LOOP;
  END IF;

  IF p_status = 'cancelled'
     AND v_prev_status IN ('paid', 'processing', 'shipped') THEN
    FOR v_item IN
      SELECT oi.variant_id, oi.quantity
      FROM order_items oi
      WHERE oi.order_id = v_order_id AND oi.variant_id IS NOT NULL
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM order_stock_movements m
        WHERE m.order_id = v_order_id
          AND m.variant_id = v_item.variant_id
          AND m.movement_type = 'credit'
      ) THEN
        UPDATE product_variants
        SET stock = stock + v_item.quantity
        WHERE id = v_item.variant_id;

        INSERT INTO order_stock_movements (
          order_id, variant_id, movement_type, quantity
        ) VALUES (
          v_order_id, v_item.variant_id, 'credit', v_item.quantity
        );
      END IF;
    END LOOP;
  END IF;

  INSERT INTO order_notifications (order_id, event_type, channel, status)
  VALUES (v_order_id, 'payment_status_' || p_status::text, 'email', 'pending');

  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.sync_order_payment_status(text, order_status, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_order_payment_status(text, order_status, text, text) TO service_role;

-- =============================================================================
-- 7. STORAGE BUCKETS & POLICIES
-- =============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('product-images', 'product-images', true)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Product images are publicly accessible"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'product-images');

CREATE POLICY "Anyone can upload product images"
  ON storage.objects FOR INSERT
  WITH CHECK (bucket_id = 'product-images');

CREATE POLICY "Admins can update product images"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'product-images'
    AND public.has_role(auth.uid(), 'admin')
  );

CREATE POLICY "Admins can delete product images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'product-images'
    AND public.has_role(auth.uid(), 'admin')
  );

INSERT INTO storage.buckets (id, name, public)
VALUES ('payment-proofs', 'payment-proofs', false)
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE POLICY "Staff can view payment proofs"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND (
      public.has_role(auth.uid(), 'admin')
      OR public.has_role(auth.uid(), 'owner')
    )
  );

CREATE POLICY "Anyone can upload payment proofs"
  ON storage.objects FOR INSERT
  WITH CHECK (bucket_id = 'payment-proofs');

CREATE POLICY "Admins can delete payment proofs"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND public.has_role(auth.uid(), 'admin')
  );

-- =============================================================================
-- 8. CLEAN SIGNATURE CATALOGUE & SHIPPING RATES
-- =============================================================================
INSERT INTO public.categories (id, name, slug, sort_order)
VALUES ('33333333-0000-0000-0000-000000000001', 'Signature Pieces', 'signature-pieces', 10)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, slug = EXCLUDED.slug;

INSERT INTO public.products (id, name, slug, description, price, category_id, status, featured, sort_order)
VALUES
('33333333-0000-0000-0000-000000000001', 'Javas Fireman Clasp', 'javas-fireman-clasp', 'Kemeja long sleeve dengan motif flora Nusantara monokrom dan konstruksi Mandarin collar. Fireman clasp menjadi aksen utama pada siluet yang tegas dan elegan.', 1299000, '33333333-0000-0000-0000-000000000001', 'active', true, 1),
('33333333-0000-0000-0000-000000000002', 'Green Javas Fireman Clasp', 'green-javas-fireman-clasp', 'Interpretasi hijau emerald dari seri Javas dengan panel batik kontras, Mandarin collar, dan fireman clasp untuk karakter heritage yang modern.', 1299000, '33333333-0000-0000-0000-000000000001', 'active', true, 2),
('33333333-0000-0000-0000-000000000003', 'Phoenix Fireman Clasp', 'phoenix-fireman-clasp', 'Statement jacket dengan phoenix crimson dan motif ornamental yang berani. Dibuat untuk menjadi pusat perhatian dengan konstruksi collar yang rapi.', 1499000, '33333333-0000-0000-0000-000000000001', 'active', true, 3),
('33333333-0000-0000-0000-000000000004', 'Dragon Fireman Clasp', 'dragon-fireman-clasp', 'Jaket batik penuh warna dengan karakter naga yang kuat. Potongan terstruktur dan fireman clasp menjaga keseimbangan antara tradisi dan tailoring kontemporer.', 1499000, '33333333-0000-0000-0000-000000000001', 'active', true, 4),
('33333333-0000-0000-0000-000000000005', 'White Phoenix Fireman Clasp', 'white-phoenix-fireman-clasp', 'Kemeja putih dengan aksen phoenix dan detail batik yang memberikan kontras bersih. Siluet long sleeve dirancang untuk pemakaian formal maupun semi-formal.', 1299000, '33333333-0000-0000-0000-000000000001', 'active', true, 5),
('33333333-0000-0000-0000-000000000006', 'Blue Phoenix Fireman Clasp', 'blue-phoenix-fireman-clasp', 'Palet biru yang tenang dipadukan dengan motif phoenix dan fireman clasp. Konstruksi Mandarin collar memberi tampilan khas RAWTIX.', 1299000, '33333333-0000-0000-0000-000000000001', 'active', true, 6),
('33333333-0000-0000-0000-000000000007', 'Suryanila Phoenix Fireman Clasp', 'suryanila-phoenix-fireman-clasp', 'Jaket printed bernuansa biru dengan motif phoenix yang ekspresif. Dirancang sebagai signature piece dengan detail panel dan collar yang presisi.', 1499000, '33333333-0000-0000-0000-000000000001', 'active', true, 7),
('33333333-0000-0000-0000-000000000008', 'Sutra ATBM Fireman Clasp', 'sutra-atbm-brown-fireman-clasp', 'Jaket bermotif cokelat yang menonjolkan tekstur kain ATBM. Fireman clasp dan Mandarin collar membentuk tampilan heritage yang refined.', 1399000, '33333333-0000-0000-0000-000000000001', 'active', true, 8),
('33333333-0000-0000-0000-000000000009', 'Sutra ATBM Fireman Clasp', 'sutra-atbm-black-fireman-clasp', 'Versi hitam dari seri Sutra ATBM dengan motif yang dalam dan versatile. Siluetnya mudah dipadukan untuk acara siang maupun malam.', 1399000, '33333333-0000-0000-0000-000000000001', 'active', true, 9),
('33333333-0000-0000-0000-000000000010', 'Swarna Ananta Fireman Clasp', 'swarna-ananta-long-sleeve', 'Signature piece long sleeve dengan motif Swarna Ananta yang kaya simbol. Konstruksi collar dan clasp dibuat untuk tampilan berkarakter.', 1399000, '33333333-0000-0000-0000-000000000001', 'active', true, 10),
('33333333-0000-0000-0000-000000000011', 'Swarna Ananta Fireman Clasp', 'swarna-ananta-short-sleeve', 'Versi short sleeve yang lebih ringan dari seri Swarna Ananta. Motif heritage tetap menjadi fokus dengan potongan yang nyaman untuk iklim tropis.', 1199000, '33333333-0000-0000-0000-000000000001', 'active', true, 11)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name, slug = EXCLUDED.slug, description = EXCLUDED.description,
  price = EXCLUDED.price, category_id = EXCLUDED.category_id, status = EXCLUDED.status,
  featured = EXCLUDED.featured, sort_order = EXCLUDED.sort_order;

INSERT INTO public.product_variants (product_id, size, stock)
SELECT p.id, size_name, 10
FROM public.products p
CROSS JOIN unnest(ARRAY['S', 'M', 'L', 'XL']) AS sizes(size_name)
WHERE p.id::text LIKE '33333333-0000-0000-0000-0000000000%'
  AND NOT EXISTS (
    SELECT 1 FROM public.product_variants existing
    WHERE existing.product_id = p.id AND existing.size = size_name
  );

DELETE FROM public.product_images
WHERE product_id::text LIKE '33333333-0000-0000-0000-0000000000%';

INSERT INTO public.product_images (product_id, url, alt_text, is_primary, sort_order)
VALUES
('33333333-0000-0000-0000-000000000001', '/catalogue/artboard-1.webp',  'Javas Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000002', '/catalogue/artboard-2.webp',  'Green Javas Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000003', '/catalogue/artboard-3.webp',  'Phoenix Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000004', '/catalogue/artboard-4.webp',  'Dragon Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000005', '/catalogue/artboard-5.webp',  'White Phoenix Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000006', '/catalogue/artboard-6.webp',  'Blue Phoenix Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000007', '/catalogue/artboard-7.webp',  'Suryanila Phoenix Fireman Clasp', true, 0),
('33333333-0000-0000-0000-000000000008', '/catalogue/artboard-8.webp',  'Sutra ATBM Fireman Clasp Brown', true, 0),
('33333333-0000-0000-0000-000000000009', '/catalogue/artboard-9.webp',  'Sutra ATBM Fireman Clasp Black', true, 0),
('33333333-0000-0000-0000-000000000010', '/catalogue/artboard-10.webp', 'Swarna Ananta Fireman Clasp Long Sleeve', true, 0),
('33333333-0000-0000-0000-000000000011', '/catalogue/artboard-11.webp', 'Swarna Ananta Fireman Clasp Short Sleeve', true, 0);

INSERT INTO public.shipping_rates (name, price, is_default, active, sort_order) VALUES
  ('JNE REG',     18000, true,  true, 1),
  ('JNE YES',     28000, false, true, 2),
  ('SiCepat REG', 15000, false, true, 3)
ON CONFLICT DO NOTHING;
