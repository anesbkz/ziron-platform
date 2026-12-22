/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 6B: STEP 1 — OFFLINE DRY RUN CLI RUNNER
 *
 * Runs an offline, non-mutating dry run migration audit.
 * Reads either synthetic production snapshot or live read-only Firestore data.
 * Produces structured diagnostic report, verification tables, and SQL previews.
 *
 * Usage:
 *   npx tsx src/migration/cli.ts
 */

import { DryRunMigrationEngine } from './dryRunEngine';
import { InMemorySnapshotExtractor, createSyntheticProductionSnapshot } from './extractor';
import { UuidRegistry } from './uuidMapper';

async function main() {
  console.log('========================================================================');
  console.log(' ZIRON / VIREXON BIOSCIENCES — SUPABASE DATA MIGRATION ENGINE');
  console.log(' PHASE 6B: STEP 1 — READ-ONLY EXTRACTION + OFFLINE DRY RUN AUDIT');
  console.log('========================================================================\n');

  console.log('[MODE] 100% READ-ONLY / OFFLINE DRY RUN (Zero database writes permitted)');
  console.log('[SOURCE] Loading synthetic production baseline snapshot...');

  const syntheticSnapshot = createSyntheticProductionSnapshot();
  const extractor = new InMemorySnapshotExtractor(syntheticSnapshot);
  const registry = new UuidRegistry();

  const engine = new DryRunMigrationEngine({
    extractor,
    registry,
    generateSqlSamples: true,
  });

  const { report, registry: mappedRegistry } = await engine.executeDryRun();

  console.log('\n--- 1. TABLE RECONCILIATION SUMMARY ---');
  console.table(
    report.reconciliation.map((r) => ({
      Table: r.tableName,
      'Source Docs': r.sourceCount,
      'Target Rows': r.targetCount,
      Difference: r.difference >= 0 ? `+${r.difference}` : r.difference,
      Status: r.status,
      Notes: r.notes || '-',
    }))
  );

  console.log('\n--- 2. IDENTIFIER MAPPING METRICS ---');
  console.log(`- Mapped Auth Identities (Firebase UID -> UUIDv5): ${mappedRegistry.authUserCount}`);
  console.log(`- Mapped Document IDs (Firestore docId -> UUIDv5): ${mappedRegistry.docIdCount}`);

  console.log('\n--- 3. DATA INTEGRITY & CONSTRAINT VALIDATION ---');
  if (report.issues.length === 0) {
    console.log('✓ All foreign-key relationships, canonical prices, and invariants PASSED.');
  } else {
    console.log(`Found ${report.issues.length} issue(s):`);
    for (const issue of report.issues) {
      console.log(`  [${issue.severity.toUpperCase()}] [${issue.code}] ${issue.entity} (${issue.entityId}): ${issue.message}`);
    }
  }

  console.log('\n--- 4. GENERATED SQL SAMPLES (PREVIEW ONLY) ---');
  for (const sample of report.sqlPreviewSample) {
    console.log(sample);
    console.log('');
  }

  console.log('========================================================================');
  console.log(` AUDIT RESULT: ${report.passed ? 'PASSED (Zero Errors)' : 'FAILED'}`);
  console.log(` Errors: ${report.errorCount} | Warnings: ${report.warningCount}`);
  console.log(` Writes executed: ${report.writesExecuted ? 'YES (CRITICAL VIOLATION)' : 'NO (100% Read-Only Safety Enforced)'}`);
  console.log('========================================================================\n');

  if (!report.passed) {
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('Migration dry run fatal error:', err);
    process.exit(1);
  });
}
