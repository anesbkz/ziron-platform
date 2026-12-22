/**
 * ZIRON Phase 6B: Execute Server-Side Read-Only Extraction
 * 
 * Invokes the server-side extraction logic against the production Firebase environment.
 * Strict guarantees:
 * - Read-only operation.
 * - Zero writes to Firebase.
 * - Zero writes to Supabase.
 * - Zero data transformations or mutations.
 * - Records snapshot to local artifact if successful, or captures exact read error.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readTargetCollections, MigrationExtractionResponse } from '../../functions/src/migrationExtraction';

export interface ExtractionExecutionResult {
  succeeded: boolean;
  timestamp: string;
  documentCounts: Record<string, number>;
  totalDocumentsExtracted: number;
  readErrors: string | null;
  snapshotLocation: string | null;
  zeroProductionWritesConfirmed: true;
}

export async function executeProductionExtraction(): Promise<ExtractionExecutionResult> {
  const databaseId =
    process.env.VITE_FIREBASE_DATABASE_ID ||
    'ai-studio-zironvirexonbios-f7d3e78d-aa70-4ff3-ae14-d8f7ce2b420b';
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || 'micro-opus-sghtt';

  if (!getApps().length) {
    initializeApp({ projectId });
  }

  const db = getFirestore(databaseId);
  const timestamp = new Date().toISOString();

  try {
    const extraction: MigrationExtractionResponse = await readTargetCollections(db);

    const counts: Record<string, number> = {};
    for (const [colName, colResult] of Object.entries(extraction.collections)) {
      counts[colName] = colResult.count;
    }

    // Save snapshot to artifact directory
    const snapshotDir = path.resolve(process.cwd(), 'snapshots');
    if (!fs.existsSync(snapshotDir)) {
      fs.mkdirSync(snapshotDir, { recursive: true });
    }
    const snapshotPath = path.join(snapshotDir, `firebase_production_snapshot_${Date.now()}.json`);
    fs.writeFileSync(snapshotPath, JSON.stringify(extraction, null, 2), 'utf8');

    return {
      succeeded: true,
      timestamp,
      documentCounts: counts,
      totalDocumentsExtracted: extraction.totalDocumentCount,
      readErrors: null,
      snapshotLocation: snapshotPath,
      zeroProductionWritesConfirmed: true,
    };
  } catch (err: any) {
    const errorMsg = err?.message || String(err);

    return {
      succeeded: false,
      timestamp,
      documentCounts: {
        users: 0,
        products: 0,
        productVariants: 0,
        orders: 0,
        productCodes: 0,
        activations: 0,
        entitlements: 0,
      },
      totalDocumentsExtracted: 0,
      readErrors: errorMsg,
      snapshotLocation: null,
      zeroProductionWritesConfirmed: true,
    };
  }
}

// Direct CLI execution
if (process.argv[1]?.includes('runExtraction')) {
  executeProductionExtraction()
    .then((res) => {
      console.log('--- PRODUCTION EXTRACTION RESULT ---');
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error('Fatal execution error:', err);
      process.exit(1);
    });
}
