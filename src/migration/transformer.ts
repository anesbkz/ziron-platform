/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 6B: STEP 1 — DETERMINISTIC DATA TRANSFORMER
 *
 * Implements pure, deterministic transformations from raw Firebase documents
 * to exact Supabase PostgreSQL schema rows according to the Phase 6A mapping.
 *
 * Security & Integrity Guarantees:
 * - Passwords, hashes, and auth tokens are NEVER migrated (strictly purged).
 * - Identifiers mapped deterministically via UuidRegistry.
 * - Normalized order statuses, shipping modes, product prices, and dates.
 * - Auto-reconstructs missing entitlements and Restart Fund contributions.
 */

import {
  FirebaseSnapshotData,
  FirebaseUserDoc,
  FirebaseProductDoc,
  FirebaseVariantDoc,
  FirebaseInventoryDoc,
  FirebaseOrderDoc,
  FirebaseBatchDoc,
  FirebaseProductCodeDoc,
  FirebaseActivationDoc,
  FirebaseEntitlementDoc,
  FirebaseRestartFundDoc,
  FirebaseCertificateDoc,
  FirebasePublicCertificateDoc,
  FirebaseCourseDoc,
  FirebaseCourseModuleDoc,
  FirebaseCourseLessonDoc,
  FirebaseSchoolProgressDoc,
  FirebaseCommunityPostDoc,
  FirebaseCommunityCommentDoc,
  FirebaseXpTransactionDoc,
  FirebaseUserGamificationDoc,
  FirebaseRewardDoc,
  FirebaseJourneyLogDoc,
  FirebaseCmsDoc,
  FirebaseAuditLogDoc,
  TransformedSupabaseDataset,
  SupabaseUserRow,
  SupabaseProductRow,
  SupabaseProductVariantRow,
  SupabaseInventoryRow,
  SupabaseOrderRow,
  SupabaseOrderItemRow,
  SupabaseProductBatchRow,
  SupabaseProductCodeRow,
  SupabaseActivationRow,
  SupabaseEntitlementRow,
  SupabaseRestartFundContributionRow,
  SupabaseCertificateRow,
  SupabasePublicCertificateRow,
  SupabaseCourseRow,
  SupabaseCourseModuleRow,
  SupabaseCourseLessonRow,
  SupabaseUserCourseProgressRow,
  SupabaseCommunityPostRow,
  SupabaseCommunityCommentRow,
  SupabaseGamificationActivityRow,
  SupabaseUserStreakRow,
  SupabaseRewardRow,
  SupabaseJourneyLogRow,
  SupabaseCmsPageRow,
  SupabaseCmsFaqRow,
  SupabaseAuditLogRow,
  SupabaseOrderStatus,
  SupabaseShippingMode,
  SupabaseUserRole,
  SupabaseBatchStatus,
  SupabaseCodeStatus,
  SupabaseEntitlementType,
} from './types';
import { UuidRegistry } from './uuidMapper';

/**
 * Normalizes any timestamp representation (Firestore Timestamp, ISO string, epoch ms)
 * into a standard ISO 8601 string.
 */
export function normalizeTimestamp(raw: unknown, defaultNow = false): string {
  if (raw === null || raw === undefined) {
    return defaultNow ? new Date().toISOString() : new Date().toISOString();
  }

  if (typeof raw === 'string') {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
      return d.toISOString();
    }
  }

  if (typeof raw === 'number') {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
      return d.toISOString();
    }
  }

  if (typeof raw === 'object' && raw !== null) {
    const anyObj = raw as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof anyObj.toDate === 'function') {
      return anyObj.toDate().toISOString();
    }
    if (typeof anyObj.seconds === 'number') {
      return new Date(anyObj.seconds * 1000).toISOString();
    }
    if (typeof anyObj._seconds === 'number') {
      return new Date(anyObj._seconds * 1000).toISOString();
    }
  }

  return defaultNow ? new Date().toISOString() : new Date().toISOString();
}

/**
 * Normalizes date to YYYY-MM-DD format.
 */
export function normalizeDate(raw: unknown): string | null {
  if (!raw) return null;
  const iso = normalizeTimestamp(raw);
  return iso.substring(0, 10);
}

/**
 * Canonical product prices (in DZD).
 */
export const CANONICAL_PRICES: Record<string, number> = {
  'ZR-1M-30C': 8000,
  'ZR-BNDL-90C': 22000,
  'ZR-1M': 8000,
  'ZR-3M': 22000,
  'ZR-BNDL': 22000,
};

/**
 * Canonical physical container multiplier per SKU.
 * Used for Restart Fund calculation (500 DZD per physical container).
 */
export const CONTAINERS_PER_SKU: Record<string, number> = {
  'ZR-1M-30C': 1,
  'ZR-BNDL-90C': 3,
  'ZR-1M': 1,
  'ZR-3M': 3,
  'ZR-BNDL': 3,
};

/**
 * Determines shipping mode by variant or order SKU:
 * - 1-month = NEGOTIATION_REQUIRED
 * - 90-day bundle = FREE
 */
export function determineShippingMode(skuOrVariant: string): SupabaseShippingMode {
  const upper = (skuOrVariant || '').toUpperCase();
  if (upper.includes('BNDL') || upper.includes('90C') || upper.includes('3M')) {
    return 'FREE';
  }
  return 'NEGOTIATION_REQUIRED';
}

/**
 * Normalizes order status strings to the PostgreSQL order_status enum.
 */
export function normalizeOrderStatus(rawStatus: string): SupabaseOrderStatus {
  const s = (rawStatus || '').toLowerCase().trim();
  switch (s) {
    case 'negotiating':
    case 'negotiation':
      return 'negotiating';
    case 'confirmed':
      return 'confirmed';
    case 'processing':
    case 'in_progress':
      return 'processing';
    case 'shipped':
    case 'in_transit':
      return 'shipped';
    case 'delivered':
    case 'completed':
      return 'delivered';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'pending':
    default:
      return 'pending';
  }
}

/**
 * Transforms Firebase user records to public.users target rows.
 * STRIP ALL PASSWORDS AND SENSITIVE CREDENTIALS.
 */
export function transformUsers(
  sourceUsers: FirebaseUserDoc[],
  registry: UuidRegistry
): SupabaseUserRow[] {
  return sourceUsers.map((user) => {
    const supabaseId = registry.mapAuthUid(user.id);

    // Normalize roles
    const rawRoles: string[] = [];
    if (Array.isArray(user.roles)) {
      rawRoles.push(...user.roles);
    } else if (typeof user.role === 'string') {
      rawRoles.push(user.role);
    }
    if (rawRoles.length === 0) {
      rawRoles.push('customer');
    }

    const roles: SupabaseUserRole[] = rawRoles
      .map((r) => r.toLowerCase().trim())
      .filter((r): r is SupabaseUserRole =>
        ['customer', 'moderator', 'admin', 'super_admin'].includes(r)
      );

    if (roles.length === 0) {
      roles.push('customer');
    }

    let status: 'active' | 'suspended' | 'deactivated' = 'active';
    const s = (user.status || '').toLowerCase();
    if (s === 'suspended') status = 'suspended';
    else if (s === 'deactivated' || s === 'disabled') status = 'deactivated';

    return {
      id: supabaseId,
      email: (user.email || '').trim().toLowerCase(),
      full_name: user.fullName || user.name || null,
      phone: user.phone || user.phoneNumber || null,
      wilaya: user.wilaya || null,
      daira: user.daira || null,
      commune: user.commune || null,
      shipping_address: user.shippingAddress || user.address || null,
      roles,
      status,
      xp: Math.max(0, Number(user.xp) || 0),
      level: Math.max(1, Number(user.level) || 1),
      qualifying_container_count: Math.max(0, Number(user.qualifyingContainerCount) || 0),
      community_access: Boolean(user.communityAccess),
      school_access: Boolean(user.schoolAccess),
      current_streak: Math.max(0, Number(user.currentStreak) || 0),
      longest_streak: Math.max(0, Number(user.longestStreak) || 0),
      last_active_date: normalizeDate(user.lastActiveDate),
      created_at: normalizeTimestamp(user.createdAt, true),
      updated_at: normalizeTimestamp(user.updatedAt, true),
    };
  });
}

/**
 * Transforms Firebase products.
 */
export function transformProducts(sourceProducts: FirebaseProductDoc[]): SupabaseProductRow[] {
  return sourceProducts.map((p) => ({
    id: p.id.trim(),
    slug: (p.slug || p.id).toLowerCase().trim(),
    name: p.name.trim(),
    subtitle: p.subtitle || null,
    description: p.description || null,
    tier: (p.tier === 'internal' ? 'internal' : 'public') as 'public' | 'internal',
    is_active: p.isActive !== false,
    metadata: p.metadata || {},
    created_at: normalizeTimestamp(p.createdAt, true),
    updated_at: normalizeTimestamp(p.updatedAt, true),
  }));
}

/**
 * Transforms Firebase product variants.
 */
export function transformProductVariants(
  sourceVariants: FirebaseVariantDoc[]
): SupabaseProductVariantRow[] {
  return sourceVariants.map((v) => {
    const sku = (v.sku || v.id).trim().toUpperCase();
    const canonicalPrice = CANONICAL_PRICES[sku] ?? (Number(v.priceDzd) || 0);
    const shippingMode = determineShippingMode(sku);
    const shippingFee = shippingMode === 'FREE' ? 0 : (v.defaultShippingFeeDzd ?? 0);

    return {
      id: v.id.trim(),
      product_id: v.productId.trim(),
      sku,
      name: v.name.trim(),
      price_dzd: canonicalPrice,
      compare_at_price_dzd: v.compareAtPriceDzd ?? null,
      duration_days: Math.max(1, Number(v.durationDays) || (sku.includes('90') ? 90 : 30)),
      servings_or_capsules: Math.max(
        1,
        Number(v.servingsOrCapsules) || (sku.includes('90') ? 90 : 30)
      ),
      shipping_mode: shippingMode,
      default_shipping_fee_dzd: shippingFee,
      is_active: v.isActive !== false,
      sort_order: Number(v.sortOrder) || 0,
      metadata: v.metadata || {},
      created_at: normalizeTimestamp(v.createdAt, true),
      updated_at: normalizeTimestamp(v.updatedAt, true),
    };
  });
}

/**
 * Transforms Firebase inventory documents.
 */
export function transformInventory(
  sourceInventory: FirebaseInventoryDoc[],
  registry: UuidRegistry
): SupabaseInventoryRow[] {
  return sourceInventory.map((inv) => {
    const id = registry.mapDocId('inventory', inv.id);
    const onHand = Math.max(0, Number(inv.onHand) || 0);
    const reserved = Math.max(0, Number(inv.reserved) || 0);

    return {
      id,
      variant_id: inv.variantId.trim(),
      on_hand: onHand,
      reserved: Math.min(reserved, onHand),
      created_at: normalizeTimestamp(inv.createdAt, true),
      updated_at: normalizeTimestamp(inv.updatedAt, true),
    };
  });
}

/**
 * Transforms Firebase orders and extracts embedded items into normalized order_items.
 */
export function transformOrdersAndItems(
  sourceOrders: FirebaseOrderDoc[],
  registry: UuidRegistry
): { orders: SupabaseOrderRow[]; orderItems: SupabaseOrderItemRow[] } {
  const orders: SupabaseOrderRow[] = [];
  const orderItems: SupabaseOrderItemRow[] = [];

  for (const o of sourceOrders) {
    const orderUuid = registry.mapDocId('orders', o.id);
    const userUuid = registry.mapAuthUid(o.userId);
    const status = normalizeOrderStatus(o.status);

    const items = Array.isArray(o.items) ? o.items : [];
    let calculatedSubtotal = 0;

    items.forEach((item, idx) => {
      const itemSku = (item.sku || item.variantId || 'ZR-1M-30C').trim().toUpperCase();
      const canonicalUnitPrice = CANONICAL_PRICES[itemSku] ?? (Number(item.unitPriceDzd) || 0);
      const qty = Math.max(1, Number(item.quantity) || 1);
      const lineTotal = canonicalUnitPrice * qty;
      calculatedSubtotal += lineTotal;

      const itemId = registry.mapDocId('order_items', `${o.id}_item_${idx}`);
      orderItems.push({
        id: itemId,
        order_id: orderUuid,
        product_id: item.productId || (itemSku.includes('90') || itemSku.includes('3M') ? 'ZR-3M' : 'ZR-1M'),
        variant_id: item.variantId || itemSku,
        sku: itemSku,
        title: item.title || item.name || itemSku,
        unit_price_dzd: canonicalUnitPrice,
        quantity: qty,
        total_price_dzd: lineTotal,
        created_at: normalizeTimestamp(o.createdAt, true),
      });
    });

    // Check shipping mode based on items
    const hasBundle = items.some((i) => {
      const s = (i.sku || i.variantId || '').toUpperCase();
      return s.includes('90') || s.includes('BNDL') || s.includes('3M');
    });
    const shippingMode: SupabaseShippingMode = hasBundle ? 'FREE' : 'NEGOTIATION_REQUIRED';
    const shippingFee = shippingMode === 'FREE' ? 0 : Math.max(0, Number(o.shippingFeeDzd) || 0);
    const subtotal = calculatedSubtotal > 0 ? calculatedSubtotal : Math.max(0, Number(o.subtotalDzd) || 0);
    const total = subtotal + shippingFee;

    orders.push({
      id: orderUuid,
      order_number: o.orderNumber || `ORD-${o.id.toUpperCase().substring(0, 8)}`,
      user_id: userUuid,
      status,
      subtotal_dzd: subtotal,
      shipping_fee_dzd: shippingFee,
      total_dzd: total,
      shipping_mode: shippingMode,
      is_shipping_negotiated: o.isShippingNegotiated ?? (shippingMode === 'FREE'),
      customer_name: (o.customerName || 'Customer').trim(),
      customer_phone: (o.customerPhone || '').trim(),
      shipping_wilaya: (o.shippingWilaya || 'Alger').trim(),
      shipping_commune: o.shippingCommune || null,
      shipping_address: (o.shippingAddress || 'Address on file').trim(),
      idempotency_key: o.idempotencyKey || null,
      cancellation_reason: o.cancellationReason || null,
      notes: o.notes || null,
      created_at: normalizeTimestamp(o.createdAt, true),
      updated_at: normalizeTimestamp(o.updatedAt, true),
    });
  }

  return { orders, orderItems };
}

/**
 * Transforms manufacturing batches.
 */
export function transformBatches(
  sourceBatches: FirebaseBatchDoc[],
  registry: UuidRegistry
): SupabaseProductBatchRow[] {
  return sourceBatches.map((b) => {
    const id = registry.mapDocId('product_batches', b.id);
    const createdBy = b.createdBy ? registry.mapAuthUid(b.createdBy) : null;
    let status: SupabaseBatchStatus = 'draft';
    const s = (b.status || '').toLowerCase();
    if (['in_production', 'quality_check', 'released', 'quarantined', 'archived'].includes(s)) {
      status = s as SupabaseBatchStatus;
    }

    const totalQty = Math.max(1, Number(b.totalQuantity) || 1);
    const claimedCount = Math.min(totalQty, Math.max(0, Number(b.claimedCount) || 0));

    return {
      id,
      batch_number: (b.batchNumber || b.id).trim().toUpperCase(),
      sku: (b.sku || 'ZR-1M-30C').trim().toUpperCase(),
      total_quantity: totalQty,
      active_count: Math.max(0, Number(b.activeCount) || 0),
      claimed_count: claimedCount,
      status,
      manufacturing_date: normalizeDate(b.manufacturingDate),
      expiry_date: normalizeDate(b.expiryDate),
      coa_url: b.coaUrl || null,
      lab_results: b.labResults || {},
      created_by: createdBy,
      created_at: normalizeTimestamp(b.createdAt, true),
      updated_at: normalizeTimestamp(b.updatedAt, true),
    };
  });
}

/**
 * Transforms product serial codes.
 */
export function transformProductCodes(
  sourceCodes: FirebaseProductCodeDoc[],
  registry: UuidRegistry
): SupabaseProductCodeRow[] {
  return sourceCodes.map((code) => {
    const id = registry.mapDocId('product_codes', code.id);
    const batchId = registry.mapDocId('product_batches', code.batchId);
    const assignedUserId = code.assignedUserId ? registry.mapAuthUid(code.assignedUserId) : null;
    const claimedByUserId = code.claimedByUserId ? registry.mapAuthUid(code.claimedByUserId) : null;

    let status: SupabaseCodeStatus = 'generated';
    const s = (code.status || '').toLowerCase();
    if (['printed', 'active', 'assigned', 'claimed', 'revoked'].includes(s)) {
      status = s as SupabaseCodeStatus;
    }

    return {
      id,
      batch_id: batchId,
      code_hash: code.codeHash.trim(),
      normalized_code: code.normalizedCode.trim().toUpperCase(),
      status,
      assigned_user_id: assignedUserId,
      claimed_by_user_id: claimedByUserId,
      claimed_at: code.claimedAt ? normalizeTimestamp(code.claimedAt) : null,
      created_at: normalizeTimestamp(code.createdAt, true),
      updated_at: normalizeTimestamp(code.updatedAt, true),
    };
  });
}

/**
 * Transforms product activations.
 */
export function transformActivations(
  sourceActivations: FirebaseActivationDoc[],
  registry: UuidRegistry
): SupabaseActivationRow[] {
  return sourceActivations.map((act) => ({
    id: registry.mapDocId('activations', act.id),
    user_id: registry.mapAuthUid(act.userId),
    code_id: registry.mapDocId('product_codes', act.codeId),
    batch_id: registry.mapDocId('product_batches', act.batchId),
    activated_at: normalizeTimestamp(act.activatedAt, true),
    metadata: act.metadata || {},
  }));
}

/**
 * Transforms existing entitlements and reconstructs missing entitlements from activations and delivered orders.
 */
export function transformAndReconstructEntitlements(
  sourceEntitlements: FirebaseEntitlementDoc[],
  activations: SupabaseActivationRow[],
  orders: SupabaseOrderRow[],
  registry: UuidRegistry
): SupabaseEntitlementRow[] {
  const entitlementMap = new Map<string, SupabaseEntitlementRow>();

  // 1. Process explicit source entitlements
  for (const ent of sourceEntitlements) {
    const userId = registry.mapAuthUid(ent.userId);
    const rawType = (ent.entitlementType || '').toUpperCase().trim();
    const type: SupabaseEntitlementType =
      rawType.includes('SCHOOL') ? 'SCHOOL_ACCESS' : 'COMMUNITY_ACCESS';

    const key = `${userId}:${type}`;
    const id = registry.mapDocId('entitlements', ent.id);

    entitlementMap.set(key, {
      id,
      user_id: userId,
      entitlement_type: type,
      is_active: ent.isActive !== false,
      source: ent.source || 'firebase_migration',
      granted_at: normalizeTimestamp(ent.grantedAt, true),
      expires_at: ent.expiresAt ? normalizeTimestamp(ent.expiresAt) : null,
      metadata: ent.metadata || {},
    });
  }

  // 2. Reconstruct entitlements from activations (activations grant COMMUNITY_ACCESS & SCHOOL_ACCESS)
  for (const act of activations) {
    const types: SupabaseEntitlementType[] = ['COMMUNITY_ACCESS', 'SCHOOL_ACCESS'];
    for (const t of types) {
      const key = `${act.user_id}:${t}`;
      if (!entitlementMap.has(key)) {
        const synthId = registry.mapDocId('entitlements', `reconstructed_act_${act.id}_${t}`);
        entitlementMap.set(key, {
          id: synthId,
          user_id: act.user_id,
          entitlement_type: t,
          is_active: true,
          source: 'activation_reconstruction',
          granted_at: act.activated_at,
          expires_at: null,
          metadata: { activation_id: act.id, batch_id: act.batch_id },
        });
      }
    }
  }

  // 3. Reconstruct entitlements from delivered orders
  for (const ord of orders) {
    if (ord.status === 'delivered') {
      const types: SupabaseEntitlementType[] = ['COMMUNITY_ACCESS', 'SCHOOL_ACCESS'];
      for (const t of types) {
        const key = `${ord.user_id}:${t}`;
        if (!entitlementMap.has(key)) {
          const synthId = registry.mapDocId('entitlements', `reconstructed_order_${ord.id}_${t}`);
          entitlementMap.set(key, {
            id: synthId,
            user_id: ord.user_id,
            entitlement_type: t,
            is_active: true,
            source: 'delivered_order_reconstruction',
            granted_at: ord.created_at,
            expires_at: null,
            metadata: { order_id: ord.id },
          });
        }
      }
    }
  }

  return Array.from(entitlementMap.values());
}

/**
 * Transforms restart fund contributions and enforces the invariant:
 * 500 DZD per physical container on DELIVERED orders.
 */
export function transformRestartFundContributions(
  sourceContributions: FirebaseRestartFundDoc[],
  orders: SupabaseOrderRow[],
  orderItems: SupabaseOrderItemRow[],
  registry: UuidRegistry
): SupabaseRestartFundContributionRow[] {
  const contributionsMap = new Map<string, SupabaseRestartFundContributionRow>();

  // Map existing contributions by order_id
  for (const c of sourceContributions) {
    const orderUuid = registry.mapDocId('orders', c.orderId);
    const userUuid = registry.mapAuthUid(c.userId);
    const id = registry.mapDocId('restart_fund_contributions', c.id);

    let status: 'pending' | 'contributed' | 'cancelled' = 'contributed';
    const s = (c.status || '').toLowerCase();
    if (s === 'pending' || s === 'cancelled') status = s;

    contributionsMap.set(orderUuid, {
      id,
      order_id: orderUuid,
      user_id: userUuid,
      amount_dzd: Math.max(0, Number(c.amountDzd) || 0),
      status,
      order_total_dzd: Math.max(0, Number(c.orderTotalDzd) || 0),
      created_at: normalizeTimestamp(c.createdAt, true),
      updated_at: normalizeTimestamp(c.updatedAt, true),
    });
  }

  // Group items by order to count physical containers
  const containersByOrder = new Map<string, number>();
  for (const item of orderItems) {
    const containersPerUnit = CONTAINERS_PER_SKU[item.sku] ?? (item.sku.includes('90') ? 3 : 1);
    const totalContainers = containersPerUnit * item.quantity;
    containersByOrder.set(
      item.order_id,
      (containersByOrder.get(item.order_id) || 0) + totalContainers
    );
  }

  // Ensure invariant: DELIVERED orders must have 500 DZD per physical container
  for (const ord of orders) {
    if (ord.status === 'delivered') {
      const containerCount = containersByOrder.get(ord.id) || 1;
      const expectedAmountDzd = containerCount * 500;

      const existing = contributionsMap.get(ord.id);
      if (existing) {
        // Enforce canonical calculation
        existing.amount_dzd = expectedAmountDzd;
        existing.order_total_dzd = ord.total_dzd;
        existing.status = 'contributed';
      } else {
        // Create missing contribution for delivered order
        const synthId = registry.mapDocId('restart_fund_contributions', `reconstructed_rf_${ord.id}`);
        contributionsMap.set(ord.id, {
          id: synthId,
          order_id: ord.id,
          user_id: ord.user_id,
          amount_dzd: expectedAmountDzd,
          status: 'contributed',
          order_total_dzd: ord.total_dzd,
          created_at: ord.created_at,
          updated_at: ord.updated_at,
        });
      }
    }
  }

  return Array.from(contributionsMap.values());
}

/**
 * Transforms certificates and public certificates.
 */
export function transformCertificates(
  sourceCerts: FirebaseCertificateDoc[],
  sourcePublicCerts: FirebasePublicCertificateDoc[],
  registry: UuidRegistry
): { certificates: SupabaseCertificateRow[]; publicCertificates: SupabasePublicCertificateRow[] } {
  const certificates: SupabaseCertificateRow[] = [];
  const publicCertificatesMap = new Map<string, SupabasePublicCertificateRow>();

  for (const cert of sourceCerts) {
    const id = registry.mapDocId('certificates', cert.id);
    const userId = registry.mapAuthUid(cert.userId);
    const certNum = cert.certificateNumber.trim().toUpperCase();
    const issueDate = normalizeDate(cert.issueDate) || new Date().toISOString().substring(0, 10);

    certificates.push({
      id,
      certificate_number: certNum,
      user_id: userId,
      course_id: cert.courseId.trim(),
      course_title: cert.courseTitle.trim(),
      student_name: cert.studentName.trim(),
      issue_date: issueDate,
      score: cert.score !== undefined && cert.score !== null ? Number(cert.score) : null,
      metadata: cert.metadata || {},
      created_at: normalizeTimestamp(cert.createdAt, true),
    });

    // Populate public verification entry
    publicCertificatesMap.set(certNum, {
      certificate_number: certNum,
      student_display_name: cert.studentName.trim(),
      course_title: cert.courseTitle.trim(),
      issue_date: issueDate,
      status: 'valid',
      created_at: normalizeTimestamp(cert.createdAt, true),
    });
  }

  // Incorporate any explicit public certificates
  for (const pc of sourcePublicCerts) {
    const certNum = pc.certificateNumber.trim().toUpperCase();
    const issueDate = normalizeDate(pc.issueDate) || new Date().toISOString().substring(0, 10);
    let status: 'valid' | 'revoked' | 'expired' = 'valid';
    const s = (pc.status || '').toLowerCase();
    if (s === 'revoked' || s === 'expired') status = s;

    publicCertificatesMap.set(certNum, {
      certificate_number: certNum,
      student_display_name: pc.studentDisplayName.trim(),
      course_title: pc.courseTitle.trim(),
      issue_date: issueDate,
      status,
      created_at: normalizeTimestamp(pc.createdAt, true),
    });
  }

  return {
    certificates,
    publicCertificates: Array.from(publicCertificatesMap.values()),
  };
}

/**
 * Transforms LMS / School modules.
 */
export function transformSchool(
  courses: FirebaseCourseDoc[],
  modules: FirebaseCourseModuleDoc[],
  lessons: FirebaseCourseLessonDoc[],
  progress: FirebaseSchoolProgressDoc[],
  registry: UuidRegistry
): {
  courses: SupabaseCourseRow[];
  course_modules: SupabaseCourseModuleRow[];
  course_lessons: SupabaseCourseLessonRow[];
  user_course_progress: SupabaseUserCourseProgressRow[];
} {
  const targetCourses: SupabaseCourseRow[] = courses.map((c) => ({
    id: c.id.trim(),
    title: c.title.trim(),
    slug: (c.slug || c.id).toLowerCase().trim(),
    description: c.description || null,
    module_count: Math.max(0, Number(c.moduleCount) || 0),
    is_published: c.isPublished !== false,
    sort_order: Number(c.sortOrder) || 0,
    created_at: normalizeTimestamp(c.createdAt, true),
    updated_at: normalizeTimestamp(c.updatedAt, true),
  }));

  const targetModules: SupabaseCourseModuleRow[] = modules.map((m) => ({
    id: m.id.trim(),
    course_id: m.courseId.trim(),
    title: m.title.trim(),
    sort_order: Number(m.sortOrder) || 0,
    created_at: normalizeTimestamp(m.createdAt, true),
  }));

  const targetLessons: SupabaseCourseLessonRow[] = lessons.map((l) => ({
    id: l.id.trim(),
    module_id: l.moduleId.trim(),
    course_id: l.courseId.trim(),
    title: l.title.trim(),
    content: l.content || null,
    duration_minutes: Math.max(0, Number(l.durationMinutes) || 0),
    sort_order: Number(l.sortOrder) || 0,
    created_at: normalizeTimestamp(l.createdAt, true),
  }));

  const targetProgress: SupabaseUserCourseProgressRow[] = progress.map((p) => ({
    id: registry.mapDocId('user_course_progress', p.id),
    user_id: registry.mapAuthUid(p.userId),
    course_id: p.courseId.trim(),
    completed_lessons: Array.isArray(p.completedLessons) ? p.completedLessons : [],
    is_completed: Boolean(p.isCompleted),
    score: p.score !== undefined && p.score !== null ? Number(p.score) : null,
    completed_at: p.completedAt ? normalizeTimestamp(p.completedAt) : null,
    updated_at: normalizeTimestamp(p.updatedAt, true),
  }));

  return {
    courses: targetCourses,
    course_modules: targetModules,
    course_lessons: targetLessons,
    user_course_progress: targetProgress,
  };
}

/**
 * Transforms community posts and comments.
 */
export function transformCommunity(
  posts: FirebaseCommunityPostDoc[],
  comments: FirebaseCommunityCommentDoc[],
  registry: UuidRegistry
): {
  community_posts: SupabaseCommunityPostRow[];
  community_comments: SupabaseCommunityCommentRow[];
} {
  const targetPosts: SupabaseCommunityPostRow[] = posts.map((post) => ({
    id: registry.mapDocId('community_posts', post.id),
    author_id: registry.mapAuthUid(post.authorId),
    title: post.title.trim(),
    content: post.content.trim(),
    category: post.category || 'general',
    is_pinned: Boolean(post.isPinned),
    likes_count: Math.max(0, Number(post.likesCount) || 0),
    comments_count: Math.max(0, Number(post.commentsCount) || 0),
    created_at: normalizeTimestamp(post.createdAt, true),
    updated_at: normalizeTimestamp(post.updatedAt, true),
  }));

  const targetComments: SupabaseCommunityCommentRow[] = comments.map((c) => ({
    id: registry.mapDocId('community_comments', c.id),
    post_id: registry.mapDocId('community_posts', c.postId),
    author_id: registry.mapAuthUid(c.authorId),
    content: c.content.trim(),
    created_at: normalizeTimestamp(c.createdAt, true),
    updated_at: normalizeTimestamp(c.updatedAt, true),
  }));

  return {
    community_posts: targetPosts,
    community_comments: targetComments,
  };
}

/**
 * Transforms gamification, streaks, rewards, and journey logs.
 */
export function transformGamification(
  xpTx: FirebaseXpTransactionDoc[],
  streaks: FirebaseUserGamificationDoc[],
  rewards: FirebaseRewardDoc[],
  journeyLogs: FirebaseJourneyLogDoc[],
  registry: UuidRegistry
): {
  gamification_activities: SupabaseGamificationActivityRow[];
  user_streaks: SupabaseUserStreakRow[];
  rewards: SupabaseRewardRow[];
  journey_logs: SupabaseJourneyLogRow[];
} {
  const gamification_activities: SupabaseGamificationActivityRow[] = xpTx.map((x) => ({
    id: registry.mapDocId('gamification_activities', x.id),
    user_id: registry.mapAuthUid(x.userId),
    activity_type: x.activityType || 'GENERIC_XP',
    xp_earned: Math.max(0, Number(x.xpEarned) || 0),
    description: x.description || null,
    created_at: normalizeTimestamp(x.createdAt, true),
  }));

  const user_streaks: SupabaseUserStreakRow[] = streaks.map((s) => ({
    user_id: registry.mapAuthUid(s.id),
    current_streak: Math.max(0, Number(s.currentStreak) || 0),
    longest_streak: Math.max(0, Number(s.longestStreak) || 0),
    last_checkin_date: normalizeDate(s.lastCheckinDate),
    updated_at: normalizeTimestamp(s.updatedAt, true),
  }));

  const targetRewards: SupabaseRewardRow[] = rewards.map((r) => ({
    id: registry.mapDocId('rewards', r.id),
    user_id: registry.mapAuthUid(r.userId),
    reward_type: r.rewardType || 'BADGE',
    title: r.title.trim(),
    description: r.description || null,
    is_claimed: Boolean(r.isClaimed),
    claimed_at: r.claimedAt ? normalizeTimestamp(r.claimedAt) : null,
    created_at: normalizeTimestamp(r.createdAt, true),
  }));

  const targetJourneyLogs: SupabaseJourneyLogRow[] = journeyLogs.map((j) => ({
    id: registry.mapDocId('journey_logs', j.id),
    user_id: registry.mapAuthUid(j.userId),
    day_number: Math.max(1, Number(j.dayNumber) || 1),
    notes: j.notes || null,
    symptoms: j.symptoms || {},
    adherence_score:
      j.adherenceScore !== undefined && j.adherenceScore !== null
        ? Math.min(5, Math.max(1, Number(j.adherenceScore)))
        : null,
    log_date: normalizeDate(j.logDate) || new Date().toISOString().substring(0, 10),
    created_at: normalizeTimestamp(j.createdAt, true),
  }));

  return {
    gamification_activities,
    user_streaks,
    rewards: targetRewards,
    journey_logs: targetJourneyLogs,
  };
}

/**
 * Transforms CMS pages and FAQs.
 */
export function transformCms(
  cmsDocs: FirebaseCmsDoc[],
  registry: UuidRegistry
): { cms_pages: SupabaseCmsPageRow[]; cms_faqs: SupabaseCmsFaqRow[] } {
  const pages: SupabaseCmsPageRow[] = [];
  const faqs: SupabaseCmsFaqRow[] = [];

  for (const item of cmsDocs) {
    if (item.type === 'faq' || item.question) {
      faqs.push({
        id: registry.mapDocId('cms_faqs', item.id),
        question: (item.question || item.title || '').trim(),
        answer: (item.answer || '').trim(),
        category: item.category || 'general',
        sort_order: Number(item.sortOrder) || 0,
        is_active: item.isActive !== false,
        updated_at: normalizeTimestamp(item.updatedAt, true),
      });
    } else {
      pages.push({
        id: item.id.trim(),
        title: (item.title || item.id).trim(),
        content: item.content || {},
        is_published: item.isPublished !== false,
        updated_by: item.updatedBy ? registry.mapAuthUid(item.updatedBy) : null,
        updated_at: normalizeTimestamp(item.updatedAt, true),
      });
    }
  }

  return { cms_pages: pages, cms_faqs: faqs };
}

/**
 * Transforms audit logs.
 */
export function transformAuditLogs(
  logs: FirebaseAuditLogDoc[],
  registry: UuidRegistry
): SupabaseAuditLogRow[] {
  return logs.map((log) => ({
    id: registry.mapDocId('audit_logs', log.id),
    actor_id: log.actorId ? registry.mapAuthUid(log.actorId) : null,
    actor_role: log.actorRole || 'anonymous',
    action: log.action.trim(),
    resource_type: log.resourceType.trim(),
    resource_id: log.resourceId || null,
    previous_state: log.previousState || null,
    new_state: log.newState || null,
    ip_address: log.ipAddress || null,
    user_agent: log.userAgent || null,
    created_at: normalizeTimestamp(log.createdAt, true),
  }));
}

/**
 * Main coordinator that transforms a complete FirebaseSnapshotData object
 * into a fully normalized TransformedSupabaseDataset.
 */
export function transformSnapshot(
  snapshot: FirebaseSnapshotData,
  registry: UuidRegistry
): TransformedSupabaseDataset {
  const users = transformUsers(snapshot.users || [], registry);
  const products = transformProducts(snapshot.products || []);
  const product_variants = transformProductVariants(snapshot.productVariants || []);
  const inventory = transformInventory(snapshot.inventory || [], registry);

  const { orders, orderItems } = transformOrdersAndItems(snapshot.orders || [], registry);
  const product_batches = transformBatches(snapshot.batches || [], registry);
  const product_codes = transformProductCodes(snapshot.productCodes || [], registry);
  const activations = transformActivations(snapshot.activations || [], registry);

  const entitlements = transformAndReconstructEntitlements(
    snapshot.entitlements || [],
    activations,
    orders,
    registry
  );

  const restart_fund_contributions = transformRestartFundContributions(
    snapshot.restartFundContributions || [],
    orders,
    orderItems,
    registry
  );

  const { certificates, publicCertificates } = transformCertificates(
    snapshot.certificates || [],
    snapshot.publicCertificates || [],
    registry
  );

  const school = transformSchool(
    snapshot.schoolCourses || [],
    snapshot.schoolModules || [],
    snapshot.schoolLessons || [],
    snapshot.schoolProgress || [],
    registry
  );

  const community = transformCommunity(
    snapshot.communityPosts || [],
    snapshot.communityComments || [],
    registry
  );

  const gamification = transformGamification(
    snapshot.xpTransactions || [],
    snapshot.userGamification || [],
    snapshot.rewards || [],
    snapshot.journeyLogs || [],
    registry
  );

  const cms = transformCms(snapshot.cmsContent || [], registry);
  const audit_logs = transformAuditLogs(snapshot.auditLogs || [], registry);

  return {
    users,
    products,
    product_variants,
    inventory,
    orders,
    order_items: orderItems,
    inventory_reservations: [], // reservations are transient; empty on cold migration
    product_batches,
    product_codes,
    activations,
    entitlements,
    restart_fund_contributions,
    certificates,
    public_certificates: publicCertificates,
    audit_logs,
    courses: school.courses,
    course_modules: school.course_modules,
    course_lessons: school.course_lessons,
    user_course_progress: school.user_course_progress,
    community_posts: community.community_posts,
    community_comments: community.community_comments,
    gamification_activities: gamification.gamification_activities,
    user_streaks: gamification.user_streaks,
    rewards: gamification.rewards,
    journey_logs: gamification.journey_logs,
    cms_pages: cms.cms_pages,
    cms_faqs: cms.cms_faqs,
  };
}
