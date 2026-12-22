/**
 * ZIRON Phase 6B — Step 1: Migration Types & Data Contracts
 * Read-only in-memory normalized data representation and validation interfaces.
 * 
 * Strict safety guarantees:
 * - Read-only inspection only.
 * - Zero writes to Firebase or Supabase.
 */

export type MigrationEntityType =
  | 'user'
  | 'product'
  | 'productVariant'
  | 'order'
  | 'orderItem'
  | 'productCode'
  | 'activation'
  | 'entitlement';

export interface NormalizedUser {
  id: string; // Target UUID in Supabase
  firebaseUid: string;
  email: string;
  fullName: string | null;
  phone: string | null;
  wilaya: string | null;
  daira: string | null;
  commune: string | null;
  shippingAddress: string | null;
  roles: ('customer' | 'moderator' | 'admin' | 'super_admin')[];
  status: 'active' | 'suspended' | 'deactivated';
  xp: number;
  level: number;
  qualifyingContainerCount: number;
  communityAccess: boolean;
  schoolAccess: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedProduct {
  id: string; // TEXT primary key
  slug: string;
  name: string;
  subtitle: string | null;
  description: string | null;
  tier: 'public' | 'internal';
  isActive: boolean;
  metadata: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedProductVariant {
  id: string; // TEXT primary key
  productId: string;
  sku: string;
  name: string;
  priceDzd: number;
  compareAtPriceDzd: number | null;
  durationDays: number;
  servingsOrCapsules: number;
  shippingMode: 'FREE' | 'NEGOTIATION_REQUIRED';
  defaultShippingFeeDzd: number;
  isActive: boolean;
  sortOrder: number;
  metadata: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedOrderItem {
  id: string; // Target UUID
  orderId: string; // Target UUID
  productId: string;
  variantId: string;
  sku: string;
  title: string;
  unitPriceDzd: number;
  quantity: number;
  totalPriceDzd: number;
  createdAt: string;
}

export interface NormalizedOrder {
  id: string; // Target UUID
  firebaseId: string;
  orderNumber: string;
  userId: string; // Target UUID
  status:
    | 'pending'
    | 'negotiating'
    | 'confirmed'
    | 'processing'
    | 'shipped'
    | 'delivered'
    | 'cancelled';
  subtotalDzd: number;
  shippingFeeDzd: number;
  totalDzd: number;
  shippingMode: 'FREE' | 'NEGOTIATION_REQUIRED';
  isShippingNegotiated: boolean;
  customerName: string;
  customerPhone: string;
  shippingWilaya: string;
  shippingCommune: string | null;
  shippingAddress: string;
  idempotencyKey: string | null;
  cancellationReason: string | null;
  notes: string | null;
  items: NormalizedOrderItem[];
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedProductCode {
  id: string; // Target UUID
  firebaseId: string;
  batchId: string; // Target UUID
  codeHash: string;
  normalizedCode: string;
  status: 'generated' | 'printed' | 'active' | 'assigned' | 'claimed' | 'revoked';
  assignedUserId: string | null; // Target UUID
  claimedByUserId: string | null; // Target UUID
  claimedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedActivation {
  id: string; // Target UUID
  firebaseId: string;
  userId: string; // Target UUID
  codeId: string; // Target UUID
  batchId: string; // Target UUID
  activatedAt: string;
  metadata: Record<string, any>;
}

export interface NormalizedEntitlement {
  id: string; // Target UUID
  firebaseId: string;
  userId: string; // Target UUID
  entitlementType: 'COMMUNITY_ACCESS' | 'SCHOOL_ACCESS';
  isActive: boolean;
  source: string;
  grantedAt: string;
  expiresAt: string | null;
  metadata: Record<string, any>;
}

export interface NormalizedDataSet {
  users: NormalizedUser[];
  products: NormalizedProduct[];
  productVariants: NormalizedProductVariant[];
  orders: NormalizedOrder[];
  productCodes: NormalizedProductCode[];
  activations: NormalizedActivation[];
  entitlements: NormalizedEntitlement[];
}

export type ValidationSeverity = 'ERROR' | 'WARNING' | 'INFO';

export interface ValidationIssue {
  code: string;
  severity: ValidationSeverity;
  entityType: MigrationEntityType;
  entityId: string;
  message: string;
  details?: Record<string, any>;
}

export interface ValidationSummary {
  totalIssues: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  isValid: boolean;
}

export interface ExtractedCollectionResult<T = any> {
  collectionName: string;
  count: number;
  records: T[];
  error?: string;
  isAccessDenied?: boolean;
}

export interface RawExtractedDataSet {
  users: ExtractedCollectionResult;
  products: ExtractedCollectionResult;
  productVariants: ExtractedCollectionResult;
  orders: ExtractedCollectionResult;
  productCodes: ExtractedCollectionResult;
  activations: ExtractedCollectionResult;
  entitlements: ExtractedCollectionResult;
  accessStatus: {
    hasFullAccess: boolean;
    missingAccessDescription?: string;
  };
}

export interface DryRunReport {
  timestamp: string;
  phase: 'PHASE_6B_STEP_1_READ_ONLY_INSPECTION';
  firebaseReadAccess: {
    available: boolean;
    reason?: string;
  };
  productionWritesAttempted: false; // Always false by design
  counts: {
    users: number;
    products: number;
    productVariants: number;
    orders: number;
    productCodes: number;
    activations: number;
    entitlements: number;
  };
  deterministicMappingsCount: number;
  validation: {
    summary: ValidationSummary;
    issues: ValidationIssue[];
  };
}
