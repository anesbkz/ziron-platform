-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 03: Row Level Security (RLS) Enablement and Security Policies
-- ==============================================================================

-- 1. ENABLE ROW LEVEL SECURITY ON ALL TABLES
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restart_fund_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_course_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gamification_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_streaks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journey_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cms_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cms_faqs ENABLE ROW LEVEL SECURITY;

-- 2. USERS TABLE POLICIES
CREATE POLICY "users_select_policy"
  ON public.users
  FOR SELECT
  USING (auth.uid() = id OR public.is_staff());

CREATE POLICY "users_insert_policy"
  ON public.users
  FOR INSERT
  WITH CHECK (auth.uid() = id OR public.is_staff());

CREATE POLICY "users_update_policy"
  ON public.users
  FOR UPDATE
  USING (auth.uid() = id OR public.is_staff())
  WITH CHECK (auth.uid() = id OR public.is_staff());

CREATE POLICY "users_delete_policy"
  ON public.users
  FOR DELETE
  USING (public.is_staff());

-- 3. PRODUCTS & VARIANTS POLICIES (Public Storefront Access)
CREATE POLICY "products_select_public_policy"
  ON public.products
  FOR SELECT
  USING ((is_active = TRUE AND tier = 'public'::product_tier) OR public.is_staff());

CREATE POLICY "products_staff_manage_policy"
  ON public.products
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "variants_select_public_policy"
  ON public.product_variants
  FOR SELECT
  USING (
    (
      is_active = TRUE
      AND EXISTS (
        SELECT 1 FROM public.products p
        WHERE p.id = product_variants.product_id
          AND p.is_active = TRUE
          AND p.tier = 'public'::product_tier
      )
    )
    OR public.is_staff()
  );

CREATE POLICY "variants_staff_manage_policy"
  ON public.product_variants
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 4. INVENTORY & RESERVATIONS (Protected Internal Ledger)
CREATE POLICY "inventory_staff_select_policy"
  ON public.inventory
  FOR SELECT
  USING (public.is_staff());

CREATE POLICY "inventory_staff_manage_policy"
  ON public.inventory
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "reservations_select_policy"
  ON public.inventory_reservations
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = inventory_reservations.order_id
        AND o.user_id = auth.uid()
    )
    OR public.is_staff()
  );

CREATE POLICY "reservations_staff_manage_policy"
  ON public.inventory_reservations
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 5. ORDERS & ORDER ITEMS POLICIES
CREATE POLICY "orders_select_policy"
  ON public.orders
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "orders_insert_policy"
  ON public.orders
  FOR INSERT
  WITH CHECK (public.is_staff());

CREATE POLICY "orders_update_policy"
  ON public.orders
  FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "order_items_select_policy"
  ON public.order_items
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_items.order_id
        AND (o.user_id = auth.uid() OR public.is_staff())
    )
  );

CREATE POLICY "order_items_insert_policy"
  ON public.order_items
  FOR INSERT
  WITH CHECK (public.is_staff());

CREATE POLICY "order_items_staff_manage_policy"
  ON public.order_items
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 6. MANUFACTURING: BATCHES & SERIAL CODES
CREATE POLICY "batches_staff_all_policy"
  ON public.product_batches
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "codes_staff_all_policy"
  ON public.product_codes
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 7. ACTIVATIONS & ENTITLEMENTS
CREATE POLICY "activations_select_policy"
  ON public.activations
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "activations_staff_manage_policy"
  ON public.activations
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "entitlements_select_policy"
  ON public.entitlements
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "entitlements_staff_manage_policy"
  ON public.entitlements
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 8. RESTART FUND CONTRIBUTIONS
CREATE POLICY "restart_fund_select_policy"
  ON public.restart_fund_contributions
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "restart_fund_staff_manage_policy"
  ON public.restart_fund_contributions
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 9. CERTIFICATES & HARDENED PUBLIC VERIFICATION
CREATE POLICY "certificates_select_policy"
  ON public.certificates
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "certificates_staff_manage_policy"
  ON public.certificates
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- Zero direct SELECT policy for non-staff prevents enumeration/scraping.
-- Public exact verification is served strictly via verify_certificate_public(cert_number).
CREATE POLICY "public_certificates_staff_select"
  ON public.public_certificates
  FOR SELECT
  USING (public.is_staff());

CREATE POLICY "public_certificates_staff_manage"
  ON public.public_certificates
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 10. AUDIT LOGS (APPEND-ONLY VIA SECURITY DEFINER, READ-ONLY FOR STAFF)
CREATE POLICY "audit_logs_staff_select_policy"
  ON public.audit_logs
  FOR SELECT
  USING (public.is_staff());

-- Zero client insert/update/delete policies for audit_logs

-- 11. SCHOOL / LMS TABLES (Entitlement Protected)
CREATE POLICY "courses_select_policy"
  ON public.courses
  FOR SELECT
  USING (
    (
      is_published = TRUE
      AND public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    )
    OR public.is_staff()
  );

CREATE POLICY "courses_staff_manage_policy"
  ON public.courses
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "course_modules_select_policy"
  ON public.course_modules
  FOR SELECT
  USING (
    (
      EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = course_modules.course_id
          AND c.is_published = TRUE
      )
      AND public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    )
    OR public.is_staff()
  );

CREATE POLICY "course_modules_staff_manage_policy"
  ON public.course_modules
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "course_lessons_select_policy"
  ON public.course_lessons
  FOR SELECT
  USING (
    (
      EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = course_lessons.course_id
          AND c.is_published = TRUE
      )
      AND public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    )
    OR public.is_staff()
  );

CREATE POLICY "course_lessons_staff_manage_policy"
  ON public.course_lessons
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "progress_select_policy"
  ON public.user_course_progress
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "progress_modify_policy"
  ON public.user_course_progress
  FOR ALL
  USING (
    (
      user_id = auth.uid()
      AND public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    )
    OR public.is_staff()
  )
  WITH CHECK (
    (
      user_id = auth.uid()
      AND public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    )
    OR public.is_staff()
  );

-- 12. COMMUNITY (Entitlement Protected)
CREATE POLICY "community_posts_select_policy"
  ON public.community_posts
  FOR SELECT
  USING (
    public.has_active_entitlement(auth.uid(), 'COMMUNITY_ACCESS'::entitlement_type)
    OR public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    OR public.is_staff()
  );

CREATE POLICY "community_posts_insert_policy"
  ON public.community_posts
  FOR INSERT
  WITH CHECK (
    (
      author_id = auth.uid()
      AND (
        public.has_active_entitlement(auth.uid(), 'COMMUNITY_ACCESS'::entitlement_type)
        OR public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
      )
    )
    OR public.is_staff()
  );

CREATE POLICY "community_posts_update_delete_policy"
  ON public.community_posts
  FOR UPDATE
  USING (author_id = auth.uid() OR public.is_staff())
  WITH CHECK (author_id = auth.uid() OR public.is_staff());

CREATE POLICY "community_posts_delete_policy"
  ON public.community_posts
  FOR DELETE
  USING (author_id = auth.uid() OR public.is_staff());

CREATE POLICY "community_comments_select_policy"
  ON public.community_comments
  FOR SELECT
  USING (
    public.has_active_entitlement(auth.uid(), 'COMMUNITY_ACCESS'::entitlement_type)
    OR public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
    OR public.is_staff()
  );

CREATE POLICY "community_comments_insert_policy"
  ON public.community_comments
  FOR INSERT
  WITH CHECK (
    (
      author_id = auth.uid()
      AND (
        public.has_active_entitlement(auth.uid(), 'COMMUNITY_ACCESS'::entitlement_type)
        OR public.has_active_entitlement(auth.uid(), 'SCHOOL_ACCESS'::entitlement_type)
      )
    )
    OR public.is_staff()
  );

CREATE POLICY "community_comments_update_policy"
  ON public.community_comments
  FOR UPDATE
  USING (author_id = auth.uid() OR public.is_staff())
  WITH CHECK (author_id = auth.uid() OR public.is_staff());

CREATE POLICY "community_comments_delete_policy"
  ON public.community_comments
  FOR DELETE
  USING (author_id = auth.uid() OR public.is_staff());

-- 13. GAMIFICATION, STREAKS, REWARDS & JOURNEY LOGS
CREATE POLICY "gamification_select_policy"
  ON public.gamification_activities
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "gamification_insert_policy"
  ON public.gamification_activities
  FOR INSERT
  WITH CHECK (public.is_staff());

CREATE POLICY "streaks_select_policy"
  ON public.user_streaks
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "streaks_modify_policy"
  ON public.user_streaks
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "rewards_select_policy"
  ON public.rewards
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "rewards_update_policy"
  ON public.rewards
  FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "rewards_staff_all_policy"
  ON public.rewards
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "journey_select_policy"
  ON public.journey_logs
  FOR SELECT
  USING (user_id = auth.uid() OR public.is_staff());

CREATE POLICY "journey_modify_policy"
  ON public.journey_logs
  FOR ALL
  USING (user_id = auth.uid() OR public.is_staff())
  WITH CHECK (user_id = auth.uid() OR public.is_staff());

-- 14. CMS (Public Read / Staff Write)
CREATE POLICY "cms_pages_select_policy"
  ON public.cms_pages
  FOR SELECT
  USING (is_published = TRUE OR public.is_staff());

CREATE POLICY "cms_pages_staff_policy"
  ON public.cms_pages
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY "cms_faqs_select_policy"
  ON public.cms_faqs
  FOR SELECT
  USING (is_active = TRUE OR public.is_staff());

CREATE POLICY "cms_faqs_staff_policy"
  ON public.cms_faqs
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());
