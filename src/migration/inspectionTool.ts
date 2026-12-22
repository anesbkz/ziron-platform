/**
 * ZIRON Phase 6B — Step 1: Read-Only Migration Inspection Tool
 * 
 * Orchestrates the dry-run inspection workflow:
 * 1. Checks Firebase read access.
 * 2. Reads raw documents for the 7 target collections.
 * 3. Converts records to in-memory normalized form with deterministic ID mapping.
 * 4. Runs full referential integrity and business validation.
 * 5. Emits a concise dry-run inspection report.
 * 
 * ZERO WRITE OPERATIONS.
 * Does not write to Firebase.
 * Does not write to Supabase.
 * Does not modify frontend behavior or Phase 2–5 code.
 */

import { DeterministicIdMapper } from './idMapper';
import {
  IFirebaseExtractor,
  FirebaseClientExtractor,
} from './extractor';
import {
  normalizeUser,
  normalizeProduct,
  normalizeProductVariant,
  normalizeOrder,
  normalizeProductCode,
  normalizeActivation,
  normalizeEntitlement,
} from './normalizer';
import { MigrationValidator } from './validator';
import {
  DryRunReport,
  NormalizedDataSet,
  RawExtractedDataSet,
} from './types';

export class MigrationInspectionTool {
  private extractor: IFirebaseExtractor;
  private idMapper: DeterministicIdMapper;

  constructor(
    extractor?: IFirebaseExtractor,
    idMapper?: DeterministicIdMapper
  ) {
    this.extractor = extractor || new FirebaseClientExtractor();
    this.idMapper = idMapper || new DeterministicIdMapper();
  }

  /**
   * Executes the dry-run migration inspection in memory.
   */
  public async runInspection(): Promise<DryRunReport> {
    const timestamp = new Date().toISOString();

    // 1. Probe access
    const access = await this.extractor.checkAccess();

    if (!access.available) {
      return {
        timestamp,
        phase: 'PHASE_6B_STEP_1_READ_ONLY_INSPECTION',
        firebaseReadAccess: {
          available: false,
          reason: access.missingAccess,
        },
        productionWritesAttempted: false,
        counts: {
          users: 0,
          products: 0,
          productVariants: 0,
          orders: 0,
          productCodes: 0,
          activations: 0,
          entitlements: 0,
        },
        deterministicMappingsCount: 0,
        validation: {
          summary: {
            totalIssues: 0,
            errorCount: 0,
            warningCount: 0,
            infoCount: 0,
            isValid: false,
          },
          issues: [],
        },
      };
    }

    // 2. Extract collections
    const rawData: RawExtractedDataSet = await this.extractor.extractAll();

    // 3. Normalize into memory with deterministic ID mapping
    const normalizedData: NormalizedDataSet = {
      users: rawData.users.records.map((r) => normalizeUser(r, this.idMapper)),
      products: rawData.products.records.map((r) => normalizeProduct(r, this.idMapper)),
      productVariants: rawData.productVariants.records.map((r) =>
        normalizeProductVariant(r, this.idMapper)
      ),
      orders: rawData.orders.records.map((r) => normalizeOrder(r, this.idMapper)),
      productCodes: rawData.productCodes.records.map((r) =>
        normalizeProductCode(r, this.idMapper)
      ),
      activations: rawData.activations.records.map((r) =>
        normalizeActivation(r, this.idMapper)
      ),
      entitlements: rawData.entitlements.records.map((r) =>
        normalizeEntitlement(r, this.idMapper)
      ),
    };

    // 4. Validate normalized data
    const validationResult = MigrationValidator.validate(normalizedData);

    // 5. Construct report
    return {
      timestamp,
      phase: 'PHASE_6B_STEP_1_READ_ONLY_INSPECTION',
      firebaseReadAccess: {
        available: true,
      },
      productionWritesAttempted: false,
      counts: {
        users: normalizedData.users.length,
        products: normalizedData.products.length,
        productVariants: normalizedData.productVariants.length,
        orders: normalizedData.orders.length,
        productCodes: normalizedData.productCodes.length,
        activations: normalizedData.activations.length,
        entitlements: normalizedData.entitlements.length,
      },
      deterministicMappingsCount: this.idMapper.getMappingsCount(),
      validation: validationResult,
    };
  }

  /**
   * Helper to format report into a clean string for logging.
   */
  public static formatReport(report: DryRunReport): string {
    const lines: string[] = [
      '==============================================================================',
      'ZIRON MIGRATION DRY-RUN INSPECTION REPORT (PHASE 6B — STEP 1)',
      '==============================================================================',
      `Timestamp:                  ${report.timestamp}`,
      `Production Writes:          ${report.productionWritesAttempted ? 'ATTEMPTED (CRITICAL ERROR)' : 'ZERO (100% READ-ONLY)'}`,
      `Firebase Read Access:       ${report.firebaseReadAccess.available ? 'AVAILABLE' : 'UNAVAILABLE'}`,
    ];

    if (!report.firebaseReadAccess.available && report.firebaseReadAccess.reason) {
      lines.push(`Missing Access Reason:      ${report.firebaseReadAccess.reason}`);
    }

    lines.push(
      '------------------------------------------------------------------------------',
      'EXTRACTED & NORMALIZED ENTITY COUNTS:',
      `  • Users:                   ${report.counts.users}`,
      `  • Products:                ${report.counts.products}`,
      `  • Product Variants:        ${report.counts.productVariants}`,
      `  • Orders:                  ${report.counts.orders}`,
      `  • Product Codes:           ${report.counts.productCodes}`,
      `  • Activations:             ${report.counts.activations}`,
      `  • Entitlements:            ${report.counts.entitlements}`,
      `  • Total Deterministic IDs: ${report.deterministicMappingsCount}`,
      '------------------------------------------------------------------------------',
      'VALIDATION SUMMARY:',
      `  • Status:                  ${report.validation.summary.isValid ? 'VALID / PASSED' : 'INVALID / ISSUES FOUND'}`,
      `  • Errors:                  ${report.validation.summary.errorCount}`,
      `  • Warnings:                ${report.validation.summary.warningCount}`,
      `  • Info:                    ${report.validation.summary.infoCount}`,
      '=============================================================================='
    );

    if (report.validation.issues.length > 0) {
      lines.push('VALIDATION ISSUES (TOP 10):');
      for (const issue of report.validation.issues.slice(0, 10)) {
        lines.push(`  [${issue.severity}] [${issue.code}] ${issue.entityType}:${issue.entityId} — ${issue.message}`);
      }
      if (report.validation.issues.length > 10) {
        lines.push(`  ... and ${report.validation.issues.length - 10} more issues.`);
      }
      lines.push('==============================================================================');
    }

    return lines.join('\n');
  }
}
