/**
 * ZIRON Phase 6B — Step 1: Migration Validation Engine
 * 
 * Performs comprehensive pre-flight verification on the in-memory normalized data:
 * 1. Missing references (foreign key integrity)
 * 2. Duplicate IDs (primary key and unique constraint integrity)
 * 3. Duplicate product codes (case-insensitive serialized code uniqueness)
 * 4. Invalid activations (single-use code constraint, user ownership, code status)
 * 5. Entitlement inconsistencies (duplicate active entitlements, profile cache drift)
 * 6. Canonical prices validation (8,000 DZD single, 22,000 DZD bundle)
 * 
 * ZERO database writes are performed.
 */

import {
  NormalizedDataSet,
  ValidationIssue,
  ValidationSummary,
  ValidationSeverity,
} from './types';

export class MigrationValidator {
  /**
   * Runs all validation rules on the normalized in-memory dataset.
   */
  public static validate(data: NormalizedDataSet): {
    summary: ValidationSummary;
    issues: ValidationIssue[];
  } {
    const issues: ValidationIssue[] = [];

    // Helper to add issue
    const addIssue = (
      code: string,
      severity: ValidationSeverity,
      entityType: ValidationIssue['entityType'],
      entityId: string,
      message: string,
      details?: Record<string, any>
    ) => {
      issues.push({ code, severity, entityType, entityId, message, details });
    };

    // Index existing target IDs for fast O(1) referential integrity lookups
    const userIds = new Set(data.users.map((u) => u.id));
    const productIds = new Set(data.products.map((p) => p.id));
    const variantIds = new Set(data.productVariants.map((v) => v.id));
    const codeIds = new Set(data.productCodes.map((c) => c.id));
    const codeMapById = new Map(data.productCodes.map((c) => [c.id, c]));

    // =========================================================================
    // 1. DUPLICATE ID CHECKS
    // =========================================================================
    this.checkDuplicates(data.users, 'id', 'user', 'DUPLICATE_USER_ID', addIssue);
    this.checkDuplicates(data.users, 'email', 'user', 'DUPLICATE_USER_EMAIL', addIssue);
    this.checkDuplicates(data.products, 'id', 'product', 'DUPLICATE_PRODUCT_ID', addIssue);
    this.checkDuplicates(data.products, 'slug', 'product', 'DUPLICATE_PRODUCT_SLUG', addIssue);
    this.checkDuplicates(data.productVariants, 'id', 'productVariant', 'DUPLICATE_VARIANT_ID', addIssue);
    this.checkDuplicates(data.productVariants, 'sku', 'productVariant', 'DUPLICATE_VARIANT_SKU', addIssue);
    this.checkDuplicates(data.orders, 'id', 'order', 'DUPLICATE_ORDER_ID', addIssue);
    this.checkDuplicates(data.orders, 'orderNumber', 'order', 'DUPLICATE_ORDER_NUMBER', addIssue);
    this.checkDuplicates(data.productCodes, 'id', 'productCode', 'DUPLICATE_PRODUCT_CODE_ID', addIssue);
    this.checkDuplicates(data.productCodes, 'codeHash', 'productCode', 'DUPLICATE_CODE_HASH', addIssue);
    this.checkDuplicates(data.activations, 'id', 'activation', 'DUPLICATE_ACTIVATION_ID', addIssue);
    this.checkDuplicates(data.entitlements, 'id', 'entitlement', 'DUPLICATE_ENTITLEMENT_ID', addIssue);

    // =========================================================================
    // 2. DUPLICATE PRODUCT CODES (CASE-INSENSITIVE TRIMMED STRING)
    // =========================================================================
    const seenCodes = new Map<string, string>();
    for (const code of data.productCodes) {
      const normalized = code.normalizedCode.trim().toUpperCase();
      if (!normalized) {
        addIssue(
          'EMPTY_PRODUCT_CODE',
          'ERROR',
          'productCode',
          code.id,
          'Product code is empty or whitespace only.'
        );
        continue;
      }
      if (seenCodes.has(normalized)) {
        addIssue(
          'DUPLICATE_PRODUCT_CODE',
          'ERROR',
          'productCode',
          code.id,
          `Duplicate product code '${normalized}' detected. First seen on ID: ${seenCodes.get(normalized)}`,
          { duplicateOf: seenCodes.get(normalized), code: normalized }
        );
      } else {
        seenCodes.set(normalized, code.id);
      }
    }

    // =========================================================================
    // 3. MISSING REFERENCES (FOREIGN KEY INTEGRITY)
    // =========================================================================
    // Variants -> Product
    for (const variant of data.productVariants) {
      if (!productIds.has(variant.productId)) {
        addIssue(
          'MISSING_REFERENCE',
          'ERROR',
          'productVariant',
          variant.id,
          `Variant '${variant.sku}' references nonexistent product '${variant.productId}'.`,
          { foreignKey: 'productId', referencedId: variant.productId }
        );
      }
    }

    // Orders -> User
    for (const order of data.orders) {
      if (!userIds.has(order.userId)) {
        addIssue(
          'MISSING_REFERENCE',
          'ERROR',
          'order',
          order.id,
          `Order '${order.orderNumber}' references nonexistent user '${order.userId}'.`,
          { foreignKey: 'userId', referencedId: order.userId }
        );
      }

      // Order Items -> Product & Variant
      for (const item of order.items) {
        if (!productIds.has(item.productId)) {
          addIssue(
            'MISSING_REFERENCE',
            'ERROR',
            'orderItem',
            item.id,
            `Order item '${item.sku}' references nonexistent product '${item.productId}'.`,
            { foreignKey: 'productId', referencedId: item.productId }
          );
        }
        if (!variantIds.has(item.variantId)) {
          addIssue(
            'MISSING_REFERENCE',
            'ERROR',
            'orderItem',
            item.id,
            `Order item '${item.sku}' references nonexistent variant '${item.variantId}'.`,
            { foreignKey: 'variantId', referencedId: item.variantId }
          );
        }
      }
    }

    // Activations -> User & Code
    for (const act of data.activations) {
      if (!userIds.has(act.userId)) {
        addIssue(
          'MISSING_REFERENCE',
          'ERROR',
          'activation',
          act.id,
          `Activation references nonexistent user '${act.userId}'.`,
          { foreignKey: 'userId', referencedId: act.userId }
        );
      }
      if (!codeIds.has(act.codeId)) {
        addIssue(
          'MISSING_REFERENCE',
          'ERROR',
          'activation',
          act.id,
          `Activation references nonexistent product code '${act.codeId}'.`,
          { foreignKey: 'codeId', referencedId: act.codeId }
        );
      }
    }

    // Entitlements -> User
    for (const ent of data.entitlements) {
      if (!userIds.has(ent.userId)) {
        addIssue(
          'MISSING_REFERENCE',
          'ERROR',
          'entitlement',
          ent.id,
          `Entitlement references nonexistent user '${ent.userId}'.`,
          { foreignKey: 'userId', referencedId: ent.userId }
        );
      }
    }

    // =========================================================================
    // 4. INVALID ACTIVATIONS
    // =========================================================================
    const activationsByCodeId = new Map<string, string[]>();
    for (const act of data.activations) {
      const existing = activationsByCodeId.get(act.codeId) || [];
      existing.push(act.id);
      activationsByCodeId.set(act.codeId, existing);

      const code = codeMapById.get(act.codeId);
      if (code) {
        // Activation code must be in claimed/active status
        if (code.status === 'revoked') {
          addIssue(
            'ACTIVATION_ON_REVOKED_CODE',
            'ERROR',
            'activation',
            act.id,
            `Activation references revoked code '${code.normalizedCode}'.`,
            { codeId: code.id, codeStatus: code.status }
          );
        }

        // Ownership match check
        if (code.claimedByUserId && code.claimedByUserId !== act.userId) {
          addIssue(
            'ACTIVATION_USER_MISMATCH',
            'ERROR',
            'activation',
            act.id,
            `Activation user '${act.userId}' does not match code claimedByUserId '${code.claimedByUserId}'.`,
            { codeClaimedBy: code.claimedByUserId, activationUser: act.userId }
          );
        }
      }
    }

    // Unique code_id constraint check (single-use product code)
    for (const [codeId, actIds] of activationsByCodeId.entries()) {
      if (actIds.length > 1) {
        addIssue(
          'MULTIPLE_ACTIVATIONS_FOR_CODE',
          'ERROR',
          'activation',
          actIds[0],
          `Code '${codeId}' has multiple activations (${actIds.length} activations). Violates unique constraint on code_id.`,
          { codeId, activationIds: actIds }
        );
      }
    }

    // =========================================================================
    // 5. ENTITLEMENT INCONSISTENCIES
    // =========================================================================
    // Supabase has CONSTRAINT unique_user_entitlement UNIQUE (user_id, entitlement_type)
    const userEntitlementKeys = new Map<string, string>();
    for (const ent of data.entitlements) {
      if (!ent.isActive) continue;
      const key = `${ent.userId}:${ent.entitlementType}`;
      if (userEntitlementKeys.has(key)) {
        addIssue(
          'DUPLICATE_ACTIVE_ENTITLEMENT',
          'ERROR',
          'entitlement',
          ent.id,
          `User '${ent.userId}' has duplicate active '${ent.entitlementType}' entitlements. Violates unique_user_entitlement.`,
          { duplicateOf: userEntitlementKeys.get(key), userId: ent.userId, type: ent.entitlementType }
        );
      } else {
        userEntitlementKeys.set(key, ent.id);
      }
    }

    // Entitlement vs UserProfile cache drift check
    const userSchoolEntitlements = new Set(
      data.entitlements
        .filter((e) => e.isActive && e.entitlementType === 'SCHOOL_ACCESS')
        .map((e) => e.userId)
    );
    for (const user of data.users) {
      if (user.schoolAccess && !userSchoolEntitlements.has(user.id)) {
        addIssue(
          'ENTITLEMENT_PROFILE_DRIFT',
          'WARNING',
          'user',
          user.id,
          `User profile has schoolAccess=true but no active SCHOOL_ACCESS entitlement record exists.`,
          { userId: user.id }
        );
      }
    }

    // =========================================================================
    // 6. CANONICAL PRICES VALIDATION (8,000 DZD / 22,000 DZD)
    // =========================================================================
    for (const variant of data.productVariants) {
      const isBundle =
        variant.sku.includes('BNDL') ||
        variant.sku.includes('90C') ||
        variant.durationDays >= 90;
      const isSingle =
        variant.sku.includes('30C') ||
        variant.sku.includes('SINGLE') ||
        variant.durationDays === 30;

      if (isSingle) {
        if (variant.priceDzd !== 8000) {
          addIssue(
            'NON_CANONICAL_PRICE',
            'ERROR',
            'productVariant',
            variant.id,
            `Single bottle variant '${variant.sku}' has non-canonical price ${variant.priceDzd} DZD. Expected 8,000 DZD.`,
            { sku: variant.sku, actualPrice: variant.priceDzd, expectedPrice: 8000 }
          );
        }
      } else if (isBundle) {
        if (variant.priceDzd !== 22000) {
          addIssue(
            'NON_CANONICAL_PRICE',
            'ERROR',
            'productVariant',
            variant.id,
            `3-Month bundle variant '${variant.sku}' has non-canonical price ${variant.priceDzd} DZD. Expected 22,000 DZD.`,
            { sku: variant.sku, actualPrice: variant.priceDzd, expectedPrice: 22000 }
          );
        }
      } else {
        // Any other variant must have positive price
        if (variant.priceDzd <= 0) {
          addIssue(
            'INVALID_PRICE',
            'ERROR',
            'productVariant',
            variant.id,
            `Variant '${variant.sku}' has invalid non-positive price ${variant.priceDzd} DZD.`,
            { sku: variant.sku, actualPrice: variant.priceDzd }
          );
        }
      }
    }

    // Build summary
    const errorCount = issues.filter((i) => i.severity === 'ERROR').length;
    const warningCount = issues.filter((i) => i.severity === 'WARNING').length;
    const infoCount = issues.filter((i) => i.severity === 'INFO').length;

    return {
      summary: {
        totalIssues: issues.length,
        errorCount,
        warningCount,
        infoCount,
        isValid: errorCount === 0,
      },
      issues,
    };
  }

  private static checkDuplicates<T extends Record<string, any>>(
    items: T[],
    key: keyof T,
    entityType: ValidationIssue['entityType'],
    code: string,
    addIssue: (
      code: string,
      severity: ValidationSeverity,
      entityType: ValidationIssue['entityType'],
      entityId: string,
      message: string,
      details?: Record<string, any>
    ) => void
  ): void {
    const seen = new Map<string, string>();
    for (const item of items) {
      const val = String(item[key] || '').trim();
      if (!val) continue;
      const itemId = String(item.id || item.uid || item[key]);
      if (seen.has(val)) {
        addIssue(
          code,
          'ERROR',
          entityType,
          itemId,
          `Duplicate ${String(key)} '${val}' found in ${entityType}. First seen on item ID: ${seen.get(val)}`,
          { field: String(key), duplicateValue: val, firstSeenId: seen.get(val) }
        );
      } else {
        seen.set(val, itemId);
      }
    }
  }
}
