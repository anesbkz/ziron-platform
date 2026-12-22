-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 04: Performance & Constraint Indexes
-- ==============================================================================

-- 1. USERS & IDENTITY
CREATE INDEX IF NOT EXISTS idx_users_email ON public.users(email);
CREATE INDEX IF NOT EXISTS idx_users_roles ON public.users USING GIN(roles);
CREATE INDEX IF NOT EXISTS idx_users_status ON public.users(status);

-- 2. PRODUCTS & VARIANTS
CREATE INDEX IF NOT EXISTS idx_products_slug ON public.products(slug);
CREATE INDEX IF NOT EXISTS idx_products_tier_active ON public.products(tier, is_active);
CREATE INDEX IF NOT EXISTS idx_variants_product_id ON public.product_variants(product_id);
CREATE INDEX IF NOT EXISTS idx_variants_sku ON public.product_variants(sku);
CREATE INDEX IF NOT EXISTS idx_variants_active ON public.product_variants(is_active);

-- 3. INVENTORY & RESERVATIONS
CREATE INDEX IF NOT EXISTS idx_inventory_variant_id ON public.inventory(variant_id);
CREATE INDEX IF NOT EXISTS idx_reservations_order_id ON public.inventory_reservations(order_id);
CREATE INDEX IF NOT EXISTS idx_reservations_variant_status ON public.inventory_reservations(variant_id, status);

-- 4. ORDERS & ORDER ITEMS
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON public.orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_idempotency_key ON public.orders(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_variant_id ON public.order_items(variant_id);

-- 5. MANUFACTURING: BATCHES & CODES
CREATE INDEX IF NOT EXISTS idx_batches_status ON public.product_batches(status);
CREATE INDEX IF NOT EXISTS idx_batches_number ON public.product_batches(batch_number);
CREATE INDEX IF NOT EXISTS idx_product_codes_batch_id ON public.product_codes(batch_id);
CREATE INDEX IF NOT EXISTS idx_product_codes_normalized ON public.product_codes(normalized_code);
CREATE INDEX IF NOT EXISTS idx_product_codes_status ON public.product_codes(status);
CREATE INDEX IF NOT EXISTS idx_product_codes_claimed_by ON public.product_codes(claimed_by_user_id);

-- 6. ACTIVATIONS & ENTITLEMENTS
CREATE INDEX IF NOT EXISTS idx_activations_user_id ON public.activations(user_id);
CREATE INDEX IF NOT EXISTS idx_activations_code_id ON public.activations(code_id);
CREATE INDEX IF NOT EXISTS idx_activations_batch_id ON public.activations(batch_id);
CREATE INDEX IF NOT EXISTS idx_entitlements_user_type ON public.entitlements(user_id, entitlement_type);
CREATE INDEX IF NOT EXISTS idx_entitlements_active ON public.entitlements(is_active);

-- 7. RESTART FUND CONTRIBUTIONS
CREATE INDEX IF NOT EXISTS idx_restart_fund_order_id ON public.restart_fund_contributions(order_id);
CREATE INDEX IF NOT EXISTS idx_restart_fund_user_id ON public.restart_fund_contributions(user_id);
CREATE INDEX IF NOT EXISTS idx_restart_fund_status ON public.restart_fund_contributions(status);

-- 8. CERTIFICATES & PUBLIC VERIFICATION
CREATE INDEX IF NOT EXISTS idx_certificates_number ON public.certificates(certificate_number);
CREATE INDEX IF NOT EXISTS idx_certificates_user_id ON public.certificates(user_id);
CREATE INDEX IF NOT EXISTS idx_public_certificates_number ON public.public_certificates(certificate_number);

-- 9. AUDIT LOGS
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON public.audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON public.audit_logs(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);

-- 10. SCHOOL / LMS
CREATE INDEX IF NOT EXISTS idx_courses_slug ON public.courses(slug);
CREATE INDEX IF NOT EXISTS idx_courses_published ON public.courses(is_published);
CREATE INDEX IF NOT EXISTS idx_modules_course_id ON public.course_modules(course_id);
CREATE INDEX IF NOT EXISTS idx_lessons_module_id ON public.course_lessons(module_id);
CREATE INDEX IF NOT EXISTS idx_lessons_course_id ON public.course_lessons(course_id);
CREATE INDEX IF NOT EXISTS idx_progress_user_course ON public.user_course_progress(user_id, course_id);

-- 11. COMMUNITY
CREATE INDEX IF NOT EXISTS idx_posts_author_id ON public.community_posts(author_id);
CREATE INDEX IF NOT EXISTS idx_posts_category ON public.community_posts(category);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON public.community_posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post_id ON public.community_comments(post_id);
CREATE INDEX IF NOT EXISTS idx_comments_author_id ON public.community_comments(author_id);

-- 12. GAMIFICATION & JOURNEY
CREATE INDEX IF NOT EXISTS idx_gamification_user_date ON public.gamification_activities(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rewards_user_id ON public.rewards(user_id);
CREATE INDEX IF NOT EXISTS idx_journey_user_date ON public.journey_logs(user_id, log_date DESC);
