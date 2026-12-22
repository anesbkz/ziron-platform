-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 10: Security Policy Hardening (Forward Migration)
--
-- Restricts direct client mutations on orders, order_items, gamification_activities,
-- rewards, and user_streaks to staff only, preventing client-side data tampering.
-- Preserves all SELECT policies and authorized SECURITY DEFINER RPC flows.
-- ==============================================================================

-- 1. ORDERS: Restrict direct INSERT and UPDATE to staff only
DROP POLICY IF EXISTS "orders_insert_policy" ON public.orders;
CREATE POLICY "orders_insert_policy"
  ON public.orders
  FOR INSERT
  WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS "orders_update_policy" ON public.orders;
CREATE POLICY "orders_update_policy"
  ON public.orders
  FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 2. ORDER ITEMS: Restrict direct INSERT to staff only
DROP POLICY IF EXISTS "order_items_insert_policy" ON public.order_items;
CREATE POLICY "order_items_insert_policy"
  ON public.order_items
  FOR INSERT
  WITH CHECK (public.is_staff());

-- 3. GAMIFICATION ACTIVITIES: Restrict direct INSERT to staff only
DROP POLICY IF EXISTS "gamification_insert_policy" ON public.gamification_activities;
CREATE POLICY "gamification_insert_policy"
  ON public.gamification_activities
  FOR INSERT
  WITH CHECK (public.is_staff());

-- 4. REWARDS: Restrict direct UPDATE to staff only
DROP POLICY IF EXISTS "rewards_update_policy" ON public.rewards;
CREATE POLICY "rewards_update_policy"
  ON public.rewards
  FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 5. USER STREAKS: Restrict all direct mutations to staff only
DROP POLICY IF EXISTS "streaks_modify_policy" ON public.user_streaks;
CREATE POLICY "streaks_modify_policy"
  ON public.user_streaks
  FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());
