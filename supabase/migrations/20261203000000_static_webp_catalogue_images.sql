-- Point the 11 signature catalogue products to lightweight static WebP assets
-- served from Cloudflare Workers Assets (/catalogue/artboard-*.webp) instead of
-- heavy 3-4MB PNGs in Supabase Storage, preventing Cached Egress exhaustion.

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
