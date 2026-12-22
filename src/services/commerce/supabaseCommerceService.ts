import { supabase } from '@/config/supabase';
import {
  CreateOrderRequest,
  CreateOrderResult,
  CancelOrderRequest,
  UpdateOrderStatusRequest,
  UpdateOrderShippingRequest,
  OrderStatus,
} from '@/types/commerce';
import { GenerationRequest, GenerationResult } from '@/types/models';

export interface SupabaseOrderResult {
  success: boolean;
  order_id: string;
  order_number?: string;
  status?: string;
  subtotal_dzd?: number;
  shipping_fee_dzd?: number;
  total_dzd?: number;
  shipping_mode?: string;
  is_shipping_negotiated?: boolean;
  is_duplicate?: boolean;
  message?: string;
}

export interface ProductCodeActivationResult {
  success: boolean;
  code_id: string;
  qualifying_container_count: number;
  community_access: boolean;
  school_access: boolean;
  new_community_granted: boolean;
  new_school_granted: boolean;
}

export type ProductCodeClaimStatus =
  | 'CLAIMED_BY_CURRENT_USER'
  | 'CLAIMED_BY_ANOTHER_USER'
  | 'UNCLAIMED'
  | 'NOT_FOUND'
  | 'AMBIGUOUS';

export interface ProductCodeReconciliationResult {
  status: ProductCodeClaimStatus;
  code_id?: string;
  claimed_at?: string;
  qualifying_container_count?: number;
}

export interface PublicCertificateRecord {
  certificate_number: string;
  student_display_name: string;
  course_title: string;
  issue_date: string;
  status: string;
}

export interface UserEntitlementRecord {
  entitlement_type: string;
  is_active: boolean;
  expires_at: string | null;
  source: string;
}

export interface RestartFundStats {
  total_contributed_dzd: number;
  delivered_orders_count: number;
}

function wrapRpcError(error: any): Error {
  const err = new Error(error.message || 'Supabase RPC execution error');
  (err as any).code = error.code;
  (err as any).details = error.details;
  (err as any).hint = error.hint;
  (err as any).status = error.status;
  return err;
}

/**
 * SupabaseCommerceService
 *
 * Provides a secure typed bridge to Supabase PostgreSQL server-side operations (Phase 4).
 * All pricing, inventory reservations, status transitions, shipping governance,
 * code activations, and audit logging execute through server-authoritative SECURITY DEFINER RPCs.
 */
export class SupabaseCommerceService {
  /**
   * Creates a customer order via public.create_customer_order RPC.
   * Resolves canonical pricing server-side, verifies inventory, and handles concurrency-safe idempotency.
   */
  public static async createOrder(request: CreateOrderRequest): Promise<SupabaseOrderResult> {
    const itemsPayload = request.items.map((it) => ({
      variant_id: it.variantId,
      quantity: it.quantity,
    }));

    const shippingPayload = {
      recipient_name: request.shippingAddress.recipientName,
      phone: request.shippingAddress.phone,
      wilaya: request.shippingAddress.wilaya,
      commune: request.shippingAddress.city,
      address: request.shippingAddress.address,
      notes: request.shippingAddress.notes || '',
    };

    const { data, error } = await supabase.rpc('create_customer_order', {
      p_items: itemsPayload,
      p_shipping_address: shippingPayload,
      p_idempotency_key: request.idempotencyKey || null,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return data as SupabaseOrderResult;
  }

  /**
   * Cancels an order via public.cancel_customer_order RPC.
   * Releases inventory and verifies customer ownership vs staff permissions.
   */
  public static async cancelOrder(request: CancelOrderRequest): Promise<{
    success: boolean;
    order_id: string;
    status: string;
    cancellation_reason?: string;
    already_cancelled?: boolean;
  }> {
    const { data, error } = await supabase.rpc('cancel_customer_order', {
      p_order_id: request.orderId,
      p_reason: request.reason || null,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return data;
  }

  /**
   * Updates order shipping via public.update_order_shipping RPC (Staff only).
   * Enforces 3-month bundle free shipping protection and updates order total.
   */
  public static async updateOrderShipping(request: UpdateOrderShippingRequest): Promise<{
    success: boolean;
    order_id: string;
    shipping_mode: string;
    shipping_fee_dzd: number;
    total_dzd: number;
    is_shipping_negotiated: boolean;
  }> {
    const shippingMode = request.shippingStatus === 'FREE' ? 'FREE' : 'NEGOTIATION_REQUIRED';
    const { data, error } = await supabase.rpc('update_order_shipping', {
      p_order_id: request.orderId,
      p_shipping_mode: shippingMode,
      p_shipping_fee_dzd: request.shippingCost,
      p_notes: request.note || null,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return data;
  }

  /**
   * Transitions order status via public.transition_order_status RPC (Staff only).
   * Validates state machine, shipping negotiation guards, inventory consumption, and delivery accounting.
   */
  public static async transitionOrderStatus(request: UpdateOrderStatusRequest): Promise<{
    success: boolean;
    order_id: string;
    previous_status?: string;
    new_status?: string;
    unchanged?: boolean;
  }> {
    const { data, error } = await supabase.rpc('transition_order_status', {
      p_order_id: request.orderId,
      p_new_status: request.status.toLowerCase(),
      p_note: request.note || null,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return data;
  }

  /**
   * Activates a physical product container code via public.claim_product_code_and_activate RPC.
   * Atomically marks code claimed, increments container count, and calculates Community/School entitlements.
   */
  public static async activateProductCode(codeRaw: string): Promise<ProductCodeActivationResult> {
    const { data, error } = await supabase.rpc('claim_product_code_and_activate', {
      p_code_raw: codeRaw,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return data as ProductCodeActivationResult;
  }

  /**
   * Generates physical product container codes via public.generate_product_codes RPC (Staff only).
   * Generates unique Crockford Base32 serialized codes and updates batch counts atomically.
   */
  public static async generateProductCodes(params: {
    batchId: string;
    productSku: string;
    quantity: number;
  }): Promise<{
    success: boolean;
    batchId: string;
    batchNumber: string;
    productSku: string;
    quantity: number;
    codes: string[];
  }> {
    const { data, error } = await supabase.rpc('generate_product_codes', {
      p_batch_id: params.batchId,
      p_product_sku: params.productSku,
      p_quantity: params.quantity,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return {
      success: true,
      batchId: data.batch_id || data.batchId || params.batchId,
      batchNumber: data.batch_number || data.batchNumber || '',
      productSku: data.product_sku || data.productSku || params.productSku,
      quantity: data.quantity || params.quantity,
      codes: data.codes || [],
    };
  }

  /**
   * Queries Supabase for an order matching the given idempotency key for safe reconciliation.
   */
  public static async getOrderByCustomerAndIdempotency(
    idempotencyKey: string
  ): Promise<any | null> {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();

      if (error) {
        console.warn('getOrderByCustomerAndIdempotency query error:', error);
        return null;
      }
      return data;
    } catch (err) {
      console.warn('getOrderByCustomerAndIdempotency exception:', err);
      return null;
    }
  }

  /**
   * Queries authoritative Supabase order state by ID for cancellation and status reconciliation.
   */
  public static async getOrderById(orderId: string): Promise<any | null> {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('*, order_items(*)')
        .eq('id', orderId)
        .maybeSingle();

      if (error) {
        console.warn('getOrderById query error:', error);
        return null;
      }
      return data;
    } catch (err) {
      console.warn('getOrderById exception:', err);
      return null;
    }
  }

  /**
   * Retrieves all orders for the specified user from Supabase.
   * Access is protected by PostgreSQL RLS (auth.uid() = user_id OR is_staff()).
   */
  public static async getCustomerOrders(userId: string): Promise<any[]> {
    const { data, error } = await supabase
      .from('orders')
      .select('*, order_items(*)')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      throw wrapRpcError(error);
    }
    return data || [];
  }

  /**
   * Retrieves orders for admin management with optional filters.
   * Access is protected by PostgreSQL RLS (requires staff role).
   */
  public static async getAllOrdersAdmin(filters?: {
    status?: string;
    shippingStatus?: string;
    limitCount?: number;
  }): Promise<any[]> {
    let query = supabase
      .from('orders')
      .select('*, order_items(*)')
      .order('created_at', { ascending: false })
      .limit(filters?.limitCount || 50);

    if (filters?.status && filters.status.toUpperCase() !== 'ALL') {
      query = query.eq('status', filters.status.toLowerCase());
    }
    if (filters?.shippingStatus && filters.shippingStatus.toUpperCase() !== 'ALL') {
      const mode = filters.shippingStatus.toUpperCase();
      if (mode === 'FREE' || mode === 'NEGOTIATION_REQUIRED') {
        query = query.eq('shipping_mode', mode);
      }
    }

    const { data, error } = await query;
    if (error) {
      throw wrapRpcError(error);
    }
    return data || [];
  }

  /**
   * Reconciles product code activation state with Supabase after ambiguous network outcome.
   */
  public static async reconcileProductCodeStatus(
    cleanCode: string,
    userId: string
  ): Promise<ProductCodeReconciliationResult> {
    try {
      // 1. Check if user already owns an activation for this code
      const { data: activations, error: actErr } = await supabase
        .from('activations')
        .select('*')
        .eq('user_id', userId);

      if (!actErr && activations && activations.length > 0) {
        const matching = activations.find(
          (a: any) =>
            (a.metadata?.code && a.metadata.code.toUpperCase() === cleanCode.toUpperCase()) ||
            a.code_id === cleanCode
        );
        if (matching) {
          const { data: userProfile } = await supabase
            .from('users')
            .select('qualifying_container_count')
            .eq('id', userId)
            .maybeSingle();

          return {
            status: 'CLAIMED_BY_CURRENT_USER',
            code_id: matching.code_id || matching.id,
            claimed_at: matching.activated_at,
            qualifying_container_count: userProfile?.qualifying_container_count || 1,
          };
        }
      }

      // 2. Query check_product_code_status RPC if present
      try {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('check_product_code_status', {
          p_code_raw: cleanCode,
        });
        if (!rpcErr && rpcData && rpcData.status) {
          return {
            status: rpcData.status as ProductCodeClaimStatus,
            code_id: rpcData.code_id,
            claimed_at: rpcData.claimed_at,
          };
        }
      } catch {
        // RPC not configured, proceed
      }

      // 3. Default: Not found in current user's activations
      return {
        status: 'UNCLAIMED',
      };
    } catch (err) {
      console.warn('reconcileProductCodeStatus error:', err);
      return {
        status: 'AMBIGUOUS',
      };
    }
  }

  /**
   * Public certificate exact-lookup verification via public.verify_certificate_public RPC.
   */
  public static async verifyCertificatePublic(
    certNumber: string
  ): Promise<PublicCertificateRecord[]> {
    const { data, error } = await supabase.rpc('verify_certificate_public', {
      p_cert_number: certNumber,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return (data || []) as PublicCertificateRecord[];
  }

  /**
   * Retrieves active entitlements for the current authenticated caller.
   */
  public static async getMyEntitlements(): Promise<UserEntitlementRecord[]> {
    const { data, error } = await supabase.rpc('get_my_entitlements');

    if (error) {
      throw wrapRpcError(error);
    }

    return (data || []) as UserEntitlementRecord[];
  }

  /**
   * Retrieves public aggregate Restart Fund stats.
   */
  public static async getRestartFundStats(): Promise<RestartFundStats> {
    const { data, error } = await supabase.rpc('get_restart_fund_stats');

    if (error) {
      throw wrapRpcError(error);
    }

    return data as RestartFundStats;
  }

  /**
   * Authoritative role governance via public.assign_user_roles RPC.
   * Enforces server-side SUPER_ADMIN privilege guard and immutable audit logging.
   */
  public static async assignUserRoles(
    targetUserId: string,
    newRoles: string[]
  ): Promise<{ success: boolean; target_user_id: string; roles: string[]; updated_at: string }> {
    const { data, error } = await supabase.rpc('assign_user_roles', {
      p_target_user_id: targetUserId,
      p_new_roles: newRoles,
    });

    if (error) {
      throw wrapRpcError(error);
    }

    return data;
  }
}
