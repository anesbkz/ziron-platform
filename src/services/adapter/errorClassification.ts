/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5 SECURITY PATCH: Mutation Error Classification & Ambiguity Guard
 *
 * Enforces safe fallback rules:
 * - Pre-dispatch unconfigured/disabled: Firebase fallback permitted.
 * - Post-dispatch deterministic rejection: Preserve domain error; never fallback.
 * - Post-dispatch ambiguous result (transport/timeout): Reconcile with Supabase; NEVER fallback to Firebase.
 */

import { isSupabaseConfigured } from '@/config/supabase';
import { isSupabaseActive, getAdapterBackend } from './adapterConfig';

export type MutationErrorCategory =
  | 'SUPABASE_NOT_CONFIGURED'
  | 'SUPABASE_DISABLED_BEFORE_REQUEST'
  | 'SUPABASE_DETERMINISTIC_REJECTION'
  | 'SUPABASE_AMBIGUOUS_RESULT';

export interface AmbiguousErrorOptions {
  operation: string;
  retryable?: boolean;
  originalError?: unknown;
  reconciliationAttempted?: boolean;
  reconciliationState?: 'RECONCILED' | 'UNCOMMITTED' | 'UNRESOLVED' | 'CONFLICT';
}

/**
 * Thrown when a mutation outcome is ambiguous or uncommitted after network interruption.
 * Surfaces a safe retryable error without mutating secondary production systems.
 */
export class AmbiguousMutationError extends Error {
  public readonly isAmbiguousMutation = true;
  public readonly operation: string;
  public readonly retryable: boolean;
  public readonly originalError?: unknown;
  public readonly reconciliationAttempted: boolean;
  public readonly reconciliationState: string;

  constructor(message: string, options: AmbiguousErrorOptions) {
    super(message);
    this.name = 'AmbiguousMutationError';
    this.operation = options.operation;
    this.retryable = options.retryable ?? true;
    this.originalError = options.originalError;
    this.reconciliationAttempted = options.reconciliationAttempted ?? true;
    this.reconciliationState = options.reconciliationState ?? 'UNRESOLVED';
  }
}

/**
 * Evaluates whether Supabase backend is configured and active BEFORE a mutation request is dispatched.
 */
export function checkPreDispatchStatus(): {
  canDispatchToSupabase: boolean;
  category?: 'SUPABASE_NOT_CONFIGURED' | 'SUPABASE_DISABLED_BEFORE_REQUEST';
} {
  const backend = getAdapterBackend();
  if (backend === 'firebase') {
    if (!isSupabaseConfigured()) {
      return { canDispatchToSupabase: false, category: 'SUPABASE_NOT_CONFIGURED' };
    }
    return { canDispatchToSupabase: false, category: 'SUPABASE_DISABLED_BEFORE_REQUEST' };
  }
  return { canDispatchToSupabase: true };
}

/**
 * Classifies an error that occurred during or after a Supabase mutation request dispatch.
 * Distinguishes deterministic database rollbacks/rejections from ambiguous transport outcomes.
 */
export function classifyMutationError(err: unknown): MutationErrorCategory {
  if (!err) {
    return 'SUPABASE_AMBIGUOUS_RESULT';
  }

  const anyErr = err as any;

  // 1. Explicit deterministic rejection marker
  if (anyErr.isDeterministic === true) {
    return 'SUPABASE_DETERMINISTIC_REJECTION';
  }

  const name = (anyErr.name || '').toString();
  const code = (anyErr.code || '').toString().toUpperCase();
  const status = Number(anyErr.status || anyErr.statusCode || 0);
  const message = (anyErr.message || '').toString();

  // 2. Clear transport / timeout / connection failure markers -> AMBIGUOUS
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_SOCKET' ||
    status === 502 ||
    status === 503 ||
    status === 504
  ) {
    return 'SUPABASE_AMBIGUOUS_RESULT';
  }

  const lowerMsg = message.toLowerCase();
  if (
    lowerMsg.includes('fetch failed') ||
    lowerMsg.includes('failed to fetch') ||
    lowerMsg.includes('network error') ||
    lowerMsg.includes('network request failed') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('connection reset') ||
    lowerMsg.includes('socket hung up') ||
    lowerMsg.includes('gateway timeout') ||
    lowerMsg.includes('abort')
  ) {
    return 'SUPABASE_AMBIGUOUS_RESULT';
  }

  // 3. PostgreSQL & PostgREST deterministic error checks
  // Standard SQLSTATE codes:
  // P0001 (RAISE EXCEPTION), 23xxx (integrity constraint), 22xxx (data exception), 42xxx (syntax/access)
  if (
    code.startsWith('PGRST') ||
    code.startsWith('23') ||
    code.startsWith('22') ||
    code === 'P0001' ||
    code.startsWith('42')
  ) {
    return 'SUPABASE_DETERMINISTIC_REJECTION';
  }

  // HTTP 4xx responses from PostgREST (400, 401, 403, 404, 409, 422) mean the server rejected the request
  if (status >= 400 && status < 500) {
    return 'SUPABASE_DETERMINISTIC_REJECTION';
  }

  // Known PostgreSQL error messages raised by our Phase 4 business logic
  if (
    lowerMsg.includes('already claimed') ||
    lowerMsg.includes('already been claimed') ||
    lowerMsg.includes('product code not found') ||
    lowerMsg.includes('not eligible for activation') ||
    lowerMsg.includes('authentication required') ||
    lowerMsg.includes('customer profile not found') ||
    lowerMsg.includes('order contains items with no inventory') ||
    lowerMsg.includes('insufficient inventory') ||
    lowerMsg.includes('cannot cancel') ||
    lowerMsg.includes('customers can only cancel orders') ||
    lowerMsg.includes('order not found') ||
    lowerMsg.includes('invalid status transition') ||
    lowerMsg.includes('shipping fee negotiation') ||
    lowerMsg.includes('shipping fee must be agreed') ||
    lowerMsg.includes('cannot transition to shipped') ||
    lowerMsg.includes('only confirmed or processing orders can be cancelled')
  ) {
    return 'SUPABASE_DETERMINISTIC_REJECTION';
  }

  // Default: If an error cannot be established as a deterministic rejection, treat as ambiguous
  return 'SUPABASE_AMBIGUOUS_RESULT';
}
