/**
 * ZIRON Phase 6B — Step 1: In-Memory Record Normalizer
 * 
 * Converts raw extracted Firebase records into normalized in-memory structures
 * matching the target Supabase schema without performing database writes.
 */

import { createHash } from 'crypto';
import { DeterministicIdMapper } from './idMapper';
import {
  NormalizedUser,
  NormalizedProduct,
  NormalizedProductVariant,
  NormalizedOrder,
  NormalizedOrderItem,
  NormalizedProductCode,
  NormalizedActivation,
  NormalizedEntitlement,
  NormalizedDataSet,
} from './types';

/**
 * Normalizes timestamp or date value to an ISO-8601 string.
 */
export function normalizeDate(value: any): string {
  if (!value) return new Date().toISOString();
  if (typeof value === 'string') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  // Firestore Timestamp with toDate() or seconds
  if (typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  if (typeof value.seconds === 'number') {
    return new Date(value.seconds * 1000).toISOString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return new Date().toISOString();
}

/**
 * Normalizes localized text object or string into a single primary string.
 */
export function normalizeText(value: any, fallback = ''): string {
  if (!value) return fallback;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object') {
    return value.en || value.fr || value.ar || Object.values(value)[0] || fallback;
  }
  return String(value);
}

export function normalizeUser(raw: any, idMapper: DeterministicIdMapper): NormalizedUser {
  const firebaseUid = String(raw.uid || raw.id || '').trim();
  const targetId = idMapper.toTargetId('user', firebaseUid);

  // Parse and normalize roles
  const rawRoles: string[] = Array.isArray(raw.roles) ? raw.roles : ['CUSTOMER'];
  const normalizedRoles = rawRoles.map((r) => {
    const roleLower = String(r).toLowerCase();
    if (['super_admin', 'superadmin'].includes(roleLower)) return 'super_admin';
    if (['admin'].includes(roleLower)) return 'admin';
    if (['moderator'].includes(roleLower)) return 'moderator';
    return 'customer';
  }) as ('customer' | 'moderator' | 'admin' | 'super_admin')[];

  // Parse status
  const rawStatus = String(raw.status || 'active').toLowerCase();
  const status = ['active', 'suspended', 'deactivated'].includes(rawStatus)
    ? (rawStatus as 'active' | 'suspended' | 'deactivated')
    : 'active';

  return {
    id: targetId,
    firebaseUid,
    email: String(raw.email || '').toLowerCase().trim(),
    fullName: raw.displayName || raw.fullName || [raw.firstName, raw.lastName].filter(Boolean).join(' ') || null,
    phone: raw.phoneNumber || raw.phone || null,
    wilaya: raw.wilaya || null,
    daira: raw.daira || null,
    commune: raw.commune || raw.city || null,
    shippingAddress: raw.address || raw.shippingAddress || null,
    roles: normalizedRoles.length > 0 ? normalizedRoles : ['customer'],
    status,
    xp: typeof raw.xp === 'number' && raw.xp >= 0 ? raw.xp : 0,
    level: typeof raw.level === 'number' && raw.level >= 1 ? raw.level : 1,
    qualifyingContainerCount:
      typeof raw.qualifyingContainerCount === 'number' && raw.qualifyingContainerCount >= 0
        ? raw.qualifyingContainerCount
        : 0,
    communityAccess: Boolean(raw.communityAccess),
    schoolAccess: Boolean(raw.schoolAccess),
    createdAt: normalizeDate(raw.createdAt),
    updatedAt: normalizeDate(raw.updatedAt),
  };
}

export function normalizeProduct(raw: any, _idMapper: DeterministicIdMapper): NormalizedProduct {
  const id = String(raw.id || raw.slug || raw.sku || '').toLowerCase().trim();
  const slug = String(raw.slug || raw.id || id).toLowerCase().trim();

  return {
    id,
    slug,
    name: normalizeText(raw.name, id),
    subtitle: raw.shortDescription ? normalizeText(raw.shortDescription) : raw.subtitle || null,
    description: raw.description ? normalizeText(raw.description) : null,
    tier: raw.tier === 'internal' ? 'internal' : 'public',
    isActive: raw.status !== 'ARCHIVED' && raw.isActive !== false,
    metadata: {
      brand: raw.brand || 'ZIRON / VIREXON BIOSCIENCES',
      productType: raw.productType || 'PHYSICAL',
      phaseNumber: raw.phaseNumber || null,
      capsuleCount: raw.capsuleCount || null,
      images: raw.images || [],
    },
    createdAt: normalizeDate(raw.createdAt),
    updatedAt: normalizeDate(raw.updatedAt),
  };
}

export function normalizeProductVariant(
  raw: any,
  _idMapper: DeterministicIdMapper
): NormalizedProductVariant {
  const id = String(raw.id || `var-${raw.sku}` || '').toLowerCase().trim();
  const productId = String(raw.productId || '').toLowerCase().trim();
  const sku = String(raw.sku || id).toUpperCase().trim();

  return {
    id,
    productId,
    sku,
    name: normalizeText(raw.name, sku),
    priceDzd: typeof raw.price === 'number' ? raw.price : Number(raw.priceDzd || 0),
    compareAtPriceDzd:
      typeof raw.compareAtPrice === 'number' ? raw.compareAtPrice : raw.compareAtPriceDzd || null,
    durationDays: typeof raw.durationDays === 'number' ? raw.durationDays : 30,
    servingsOrCapsules:
      typeof raw.quantity === 'number'
        ? raw.quantity
        : typeof raw.servingsOrCapsules === 'number'
        ? raw.servingsOrCapsules
        : 30,
    shippingMode: raw.shippingMode === 'FREE' ? 'FREE' : 'NEGOTIATION_REQUIRED',
    defaultShippingFeeDzd: typeof raw.shippingFee === 'number' ? raw.shippingFee : 0,
    isActive: raw.status !== 'ARCHIVED' && raw.isActive !== false,
    sortOrder: typeof raw.sortOrder === 'number' ? raw.sortOrder : 0,
    metadata: {
      unit: raw.unit || 'capsules',
      inventoryId: raw.inventoryId || null,
    },
    createdAt: normalizeDate(raw.createdAt),
    updatedAt: normalizeDate(raw.updatedAt),
  };
}

export function normalizeOrder(raw: any, idMapper: DeterministicIdMapper): NormalizedOrder {
  const firebaseId = String(raw.id || '').trim();
  const targetId = idMapper.toTargetId('order', firebaseId);
  const rawUserId = String(raw.userId || '').trim();
  const userId = idMapper.toTargetId('user', rawUserId);

  // Status mapping
  const rawStatus = String(raw.status || 'pending').toLowerCase();
  let status: NormalizedOrder['status'] = 'pending';
  if (['pending', 'negotiating', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'].includes(rawStatus)) {
    status = rawStatus as NormalizedOrder['status'];
  } else if (rawStatus === 'paid') {
    status = 'confirmed';
  }

  const subtotalDzd = Number(raw.subtotal || raw.subtotalDzd || 0);
  const shippingFeeDzd = Number(raw.shippingCost || raw.shippingFeeDzd || 0);
  const totalDzd = Number(raw.total || raw.totalDzd || subtotalDzd + shippingFeeDzd);

  const rawShipping = raw.shippingAddress || {};
  const customerName =
    rawShipping.recipientName || rawShipping.customerName || raw.customerName || 'Anonymous Customer';
  const customerPhone = rawShipping.phone || rawShipping.customerPhone || raw.customerPhone || '';
  const shippingWilaya = rawShipping.wilaya || rawShipping.state || raw.shippingWilaya || 'Unknown';
  const shippingCommune = rawShipping.city || rawShipping.commune || null;
  const shippingAddress = rawShipping.address || raw.shippingAddress || 'Address on file';

  const rawItems: any[] = Array.isArray(raw.items) ? raw.items : [];
  const items: NormalizedOrderItem[] = rawItems.map((item, idx) => {
    const itemId = idMapper.toTargetId('orderItem', `${firebaseId}_item_${idx}`);
    const variantId = String(item.variantId || '').toLowerCase().trim();
    const productId = String(item.productId || variantId.replace(/^var-/, '')).toLowerCase().trim();
    const unitPrice = Number(item.unitPrice || item.price || 0);
    const qty = Number(item.quantity || 1);
    const totalPrice = Number(item.totalPrice || unitPrice * qty);

    return {
      id: itemId,
      orderId: targetId,
      productId,
      variantId,
      sku: String(item.sku || variantId).toUpperCase(),
      title: item.title || item.name || variantId,
      unitPriceDzd: unitPrice,
      quantity: qty,
      totalPriceDzd: totalPrice,
      createdAt: normalizeDate(raw.createdAt),
    };
  });

  return {
    id: targetId,
    firebaseId,
    orderNumber: String(raw.orderNumber || raw.id || `ZR-ORD-${firebaseId.slice(0, 8)}`),
    userId,
    status,
    subtotalDzd,
    shippingFeeDzd,
    totalDzd,
    shippingMode: raw.shippingMode === 'free' || raw.shippingMode === 'FREE' ? 'FREE' : 'NEGOTIATION_REQUIRED',
    isShippingNegotiated: Boolean(raw.isShippingNegotiated ?? (shippingFeeDzd > 0 || raw.shippingMode === 'free')),
    customerName,
    customerPhone,
    shippingWilaya,
    shippingCommune,
    shippingAddress,
    idempotencyKey: raw.idempotencyKey || null,
    cancellationReason: raw.cancellationReason || raw.metadata?.cancellationReason || null,
    notes: raw.notes || null,
    items,
    createdAt: normalizeDate(raw.createdAt),
    updatedAt: normalizeDate(raw.updatedAt),
  };
}

export function normalizeProductCode(
  raw: any,
  idMapper: DeterministicIdMapper
): NormalizedProductCode {
  const firebaseId = String(raw.id || raw.code || '').trim();
  const targetId = idMapper.toTargetId('productCode', firebaseId);
  const normalizedCode = String(raw.code || '').trim().toUpperCase();
  const codeHash = createHash('sha256').update(normalizedCode).digest('hex');

  const rawBatchId = String(raw.batchId || 'default-batch').trim();
  const batchId = idMapper.generateDeterministicUuid('productCode', rawBatchId);

  // Status mapping
  const rawStatus = String(raw.status || (raw.isActivated ? 'claimed' : 'active')).toLowerCase();
  let status: NormalizedProductCode['status'] = 'generated';
  if (['generated', 'printed', 'active', 'assigned', 'claimed', 'revoked'].includes(rawStatus)) {
    status = rawStatus as NormalizedProductCode['status'];
  } else if (rawStatus === 'used' || raw.isActivated) {
    status = 'claimed';
  }

  const assignedUserId = raw.assignedUserId ? idMapper.toTargetId('user', String(raw.assignedUserId)) : null;
  const claimedByUserId = raw.activatedByUserId || raw.claimedByUserId
    ? idMapper.toTargetId('user', String(raw.activatedByUserId || raw.claimedByUserId))
    : null;

  return {
    id: targetId,
    firebaseId,
    batchId,
    codeHash,
    normalizedCode,
    status,
    assignedUserId,
    claimedByUserId,
    claimedAt: raw.activatedAt || raw.claimedAt ? normalizeDate(raw.activatedAt || raw.claimedAt) : null,
    createdAt: normalizeDate(raw.createdAt),
    updatedAt: normalizeDate(raw.updatedAt),
  };
}

export function normalizeActivation(
  raw: any,
  idMapper: DeterministicIdMapper
): NormalizedActivation {
  const firebaseId = String(raw.id || '').trim();
  const targetId = idMapper.toTargetId('activation', firebaseId);
  const userId = idMapper.toTargetId('user', String(raw.userId || '').trim());
  
  // Resolve codeId deterministically
  const codeKey = String(raw.codeId || raw.code || '').trim();
  const codeId = idMapper.toTargetId('productCode', codeKey);

  const rawBatchId = String(raw.batchId || 'default-batch').trim();
  const batchId = idMapper.generateDeterministicUuid('productCode', rawBatchId);

  return {
    id: targetId,
    firebaseId,
    userId,
    codeId,
    batchId,
    activatedAt: normalizeDate(raw.activatedAt),
    metadata: {
      code: raw.code || null,
      productSku: raw.productSku || null,
      entitlementsGranted: raw.entitlementsGranted || [],
    },
  };
}

export function normalizeEntitlement(
  raw: any,
  idMapper: DeterministicIdMapper
): NormalizedEntitlement {
  const firebaseId = String(raw.id || `${raw.userId}_${raw.entitlementType}`).trim();
  const targetId = idMapper.toTargetId('entitlement', firebaseId);
  const userId = idMapper.toTargetId('user', String(raw.userId || '').trim());

  const rawType = String(raw.entitlementType || '').toUpperCase();
  const entitlementType: NormalizedEntitlement['entitlementType'] =
    rawType === 'SCHOOL_ACCESS' ? 'SCHOOL_ACCESS' : 'COMMUNITY_ACCESS';

  const isActive = raw.status === 'ACTIVE' || raw.isActive === true;

  return {
    id: targetId,
    firebaseId,
    userId,
    entitlementType,
    isActive,
    source: raw.source || raw.activationId || 'MIGRATION_INITIAL',
    grantedAt: normalizeDate(raw.grantedAt || raw.createdAt),
    expiresAt: raw.expiresAt ? normalizeDate(raw.expiresAt) : null,
    metadata: {
      sourceProductSku: raw.sourceProductSku || null,
      sourceCode: raw.sourceCode || null,
      activationId: raw.activationId || null,
    },
  };
}
