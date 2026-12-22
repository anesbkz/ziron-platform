/**
 * ZIRON Phase 6B — Step 1: Standards-Compliant Deterministic ID Mapper
 * 
 * Implements standard RFC 4122 UUID Version 5 (name-based using SHA-1)
 * with a fixed ZIRON migration namespace UUID for reproducible mapping
 * from Firebase document IDs to PostgreSQL UUID columns.
 * 
 * Standards Compliance:
 * - RFC 4122 Section 4.3: Version 5 name-based UUID using SHA-1.
 * - Determinism: Identical entity type and Firebase ID always produce the identical UUID.
 * - Bidirectional: Maps Firebase ID → target UUID and target UUID → Firebase ID.
 * - Preserved Identifiers: Retains canonical slug/SKU strings for product and variant tables.
 * - In-Memory Isolation: Zero database reads or writes; zero production mutations.
 */

import { createHash } from 'crypto';
import { MigrationEntityType } from './types';

/**
 * Fixed RFC 4122 Namespace UUID for ZIRON Phase 6B Migration.
 * Used as the base binary namespace for generating Version 5 UUIDs.
 */
export const ZIRON_MIGRATION_NAMESPACE = '7a8f3b92-96c8-5dc4-b771-4475456f9b01';

// Pre-parse the 16-byte binary representation of the namespace UUID
const NAMESPACE_BYTES = Buffer.from(ZIRON_MIGRATION_NAMESPACE.replace(/-/g, ''), 'hex');

export class DeterministicIdMapper {
  private firebaseToTarget = new Map<string, string>();
  private targetToFirebase = new Map<string, string>();

  private makeKey(entityType: MigrationEntityType, id: string): string {
    return `${entityType}:${id}`;
  }

  /**
   * Generates a standards-compliant RFC 4122 Version 5 UUID (SHA-1 name-based).
   * 
   * RFC 4122 Section 4.3 steps:
   * 1. Allocate a 16-octet binary namespace UUID.
   * 2. Append the name string as UTF-8 octets.
   * 3. Compute the SHA-1 hash (160 bits / 20 octets).
   * 4. Copy hash octets 0..15 to the UUID buffer.
   * 5. Set version 5 (0101): octet 6 = (octet 6 & 0x0f) | 0x50.
   * 6. Set RFC 4122 variant (10xx): octet 8 = (octet 8 & 0x3f) | 0x80.
   * 7. Format as lowercase hexadecimal string in 8-4-4-4-12 grouping.
   */
  public generateDeterministicUuid(entityType: MigrationEntityType, sourceId: string): string {
    const nameBytes = Buffer.from(`${entityType}:${sourceId.trim()}`, 'utf8');

    // SHA-1 hash over namespace + name
    const hash = createHash('sha1')
      .update(NAMESPACE_BYTES)
      .update(nameBytes)
      .digest();

    const uuidBytes = Buffer.alloc(16);
    hash.copy(uuidBytes, 0, 0, 16);

    // RFC 4122 Version 5: high 4 bits of octet 6 are 0101
    uuidBytes[6] = (uuidBytes[6] & 0x0f) | 0x50;

    // RFC 4122 Variant: high 2 bits of octet 8 are 10
    uuidBytes[8] = (uuidBytes[8] & 0x3f) | 0x80;

    const hex = uuidBytes.toString('hex');
    return `${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20, 32)}`;
  }

  /**
   * Maps a Firebase document ID to a target Supabase ID.
   * For products and variants, retains canonical string IDs if they match canonical slug/SKU formats.
   * For all UUID-backed tables (users, orders, product_codes, activations, entitlements), generates an RFC 4122 UUID v5.
   */
  public toTargetId(entityType: MigrationEntityType, firebaseId: string): string {
    if (!firebaseId) {
      throw new Error(`Cannot map empty Firebase ID for entity type ${entityType}`);
    }

    const key = this.makeKey(entityType, firebaseId);
    const existing = this.firebaseToTarget.get(key);
    if (existing) {
      return existing;
    }

    let targetId: string;

    // Products and variants in Supabase schema use TEXT primary keys (slugs / SKUs)
    if (entityType === 'product' || entityType === 'productVariant') {
      if (/^[a-z0-9_-]+$/i.test(firebaseId)) {
        targetId = firebaseId.toLowerCase();
      } else {
        targetId = this.generateDeterministicUuid(entityType, firebaseId);
      }
    } else {
      // Tables requiring PostgreSQL UUID primary keys
      targetId = this.generateDeterministicUuid(entityType, firebaseId);
    }

    this.firebaseToTarget.set(key, targetId);
    this.targetToFirebase.set(this.makeKey(entityType, targetId), firebaseId);
    return targetId;
  }

  /**
   * Reverse lookup: Retrieves the original Firebase ID from a target ID.
   */
  public getFirebaseId(entityType: MigrationEntityType, targetId: string): string | undefined {
    return this.targetToFirebase.get(this.makeKey(entityType, targetId));
  }

  /**
   * Checks if an ID has already been mapped.
   */
  public hasMapping(entityType: MigrationEntityType, firebaseId: string): boolean {
    return this.firebaseToTarget.has(this.makeKey(entityType, firebaseId));
  }

  /**
   * Returns total count of unique mappings currently held in memory.
   */
  public getMappingsCount(): number {
    return this.firebaseToTarget.size;
  }

  /**
   * Clears internal state (useful in test teardown).
   */
  public clear(): void {
    this.firebaseToTarget.clear();
    this.targetToFirebase.clear();
  }
}
