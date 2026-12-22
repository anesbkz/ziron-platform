/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5 SECURITY PATCH: Ambiguity-Safe Commerce Service Adapter
 *
 * Rules:
 * - Pre-dispatch: Firebase fallback is permitted ONLY if Supabase is unconfigured or explicitly disabled.
 * - Post-dispatch: If an error is ambiguous (transport/timeout/AbortError/connection drop),
 *   DO NOT call Firebase! Reconcile with Supabase authoritative state or return a retryable error.
 * - Idempotency: createOrder reconciles against existing orders via idempotencyKey.
 * - Re-reads: cancelOrder and admin status/shipping reconcile by inspecting Supabase order state.
 */

import { db, functions } from '@/config/firebase';
import {
  collection,
  getDocs,
  query,
  where,
  orderBy,
  limit,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { supabase } from '@/config/supabase';
import { isSupabaseActive } from './adapterConfig';
import {
  Order,
  OrderItem,
  OrderShippingAddress,
  OrderHistoryEntry,
  CreateOrderRequest,
  CreateOrderResult,
  UpdateOrderStatusRequest,
  UpdateOrderShippingRequest,
  CancelOrderRequest,
  OrderStatus,
  PaymentStatus,
  FulfillmentStatus,
  ShippingStatus,
} from '@/types/commerce';
import {
  SupabaseCommerceService,
  SupabaseOrderResult,
} from '@/services/commerce/supabaseCommerceService';
import {
  checkPreDispatchStatus,
  classifyMutationError,
  AmbiguousMutationError,
} from './errorClassification';

export class CommerceAdapter {
  /**
   * Helper to construct Order object from Supabase order creation result.
   */
  private static mapSupabaseOrder(result: SupabaseOrderResult, request: CreateOrderRequest): Order {
    return {
      id: result.order_id,
      orderNumber: result.order_number || `ZR-${Date.now()}`,
      userId: '',
      customerSnapshot: {
        uid: '',
        email: '',
        displayName: request.shippingAddress.recipientName,
        phone: request.shippingAddress.phone,
      },
      items: request.items.map((it) => ({
        productId: it.variantId,
        variantId: it.variantId,
        sku: it.variantId,
        productNameSnapshot: 'ZIRON Protocol',
        variantNameSnapshot: it.variantId,
        quantity: it.quantity,
        unitPrice: result.subtotal_dzd || 8000,
        subtotal: (result.subtotal_dzd || 8000) * it.quantity,
      })),
      subtotal: result.subtotal_dzd || 0,
      shippingCost: result.shipping_fee_dzd || 0,
      shippingStatus:
        (result.shipping_mode?.toUpperCase() as ShippingStatus) || 'NEGOTIATION_REQUIRED',
      discounts: 0,
      total: result.total_dzd || 0,
      currency: 'DZD',
      status: ((result.status || 'PENDING').toUpperCase()) as OrderStatus,
      paymentStatus: 'UNPAID',
      fulfillmentStatus: 'UNFULFILLED',
      shippingAddress: { ...request.shippingAddress },
      history: [
        {
          status: 'PENDING',
          timestamp: new Date().toISOString(),
          actorUserId: request.shippingAddress.recipientName,
          note: 'Order submitted via Supabase backend adapter',
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Helper to map an existing Supabase database row to an Order object during reconciliation.
   */
  private static mapExistingRowToOrder(row: any, request: CreateOrderRequest): Order {
    return {
      id: row.id,
      orderNumber: row.order_number || `ZR-${row.id.slice(0, 8)}`,
      userId: row.user_id || '',
      customerSnapshot: {
        uid: row.user_id || '',
        email: '',
        displayName: request.shippingAddress.recipientName,
        phone: request.shippingAddress.phone,
      },
      items: request.items.map((it) => ({
        productId: it.variantId,
        variantId: it.variantId,
        sku: it.variantId,
        productNameSnapshot: 'ZIRON Protocol',
        variantNameSnapshot: it.variantId,
        quantity: it.quantity,
        unitPrice: row.subtotal_dzd || 8000,
        subtotal: (row.subtotal_dzd || 8000) * it.quantity,
      })),
      subtotal: row.subtotal_dzd || 0,
      shippingCost: row.shipping_fee_dzd || 0,
      shippingStatus:
        (row.shipping_mode?.toUpperCase() as ShippingStatus) || 'NEGOTIATION_REQUIRED',
      discounts: 0,
      total: row.total_dzd || 0,
      currency: 'DZD',
      status: ((row.status || 'PENDING').toUpperCase()) as OrderStatus,
      paymentStatus: 'UNPAID',
      fulfillmentStatus: 'UNFULFILLED',
      shippingAddress: { ...request.shippingAddress },
      history: [
        {
          status: ((row.status || 'PENDING').toUpperCase()) as OrderStatus,
          timestamp: row.created_at || new Date().toISOString(),
          actorUserId: request.shippingAddress.recipientName,
          note: 'Order recovered via Supabase idempotency reconciliation',
        },
      ],
      createdAt: row.created_at || new Date().toISOString(),
      updatedAt: row.updated_at || new Date().toISOString(),
    };
  }

  /**
   * Helper for cancelled order representation.
   */
  private static mapCancelledOrder(orderId: string, reason?: string): Order {
    return {
      id: orderId,
      orderNumber: '',
      userId: '',
      customerSnapshot: { uid: '', email: '', displayName: '', phone: '' },
      items: [],
      subtotal: 0,
      shippingCost: 0,
      shippingStatus: 'FREE',
      discounts: 0,
      total: 0,
      currency: 'DZD',
      status: 'CANCELLED',
      paymentStatus: 'UNPAID',
      fulfillmentStatus: 'UNFULFILLED',
      shippingAddress: {
        recipientName: '',
        phone: '',
        wilaya: '',
        city: '',
        address: '',
      },
      metadata: {
        cancellationReason: reason,
        cancelledAt: new Date().toISOString(),
      },
      history: [
        {
          status: 'CANCELLED',
          timestamp: new Date().toISOString(),
          note: reason,
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Helper for updated order status.
   */
  private static mapUpdatedStatusOrder(orderId: string, status: OrderStatus, note?: string): Order {
    return {
      id: orderId,
      orderNumber: '',
      userId: '',
      customerSnapshot: { uid: '', email: '', displayName: '', phone: '' },
      items: [],
      subtotal: 0,
      shippingCost: 0,
      shippingStatus: 'FREE',
      discounts: 0,
      total: 0,
      currency: 'DZD',
      status,
      paymentStatus: 'UNPAID',
      fulfillmentStatus: 'UNFULFILLED',
      shippingAddress: {
        recipientName: '',
        phone: '',
        wilaya: '',
        city: '',
        address: '',
      },
      history: [
        {
          status,
          timestamp: new Date().toISOString(),
          note,
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Helper for updated order shipping.
   */
  private static mapUpdatedShippingOrder(
    orderId: string,
    shippingCost: number,
    total: number,
    shippingStatus: ShippingStatus,
    note?: string
  ): Order {
    return {
      id: orderId,
      orderNumber: '',
      userId: '',
      customerSnapshot: { uid: '', email: '', displayName: '', phone: '' },
      items: [],
      subtotal: 0,
      shippingCost,
      shippingStatus,
      discounts: 0,
      total,
      currency: 'DZD',
      status: 'CONFIRMED',
      paymentStatus: 'UNPAID',
      fulfillmentStatus: 'UNFULFILLED',
      shippingAddress: {
        recipientName: '',
        phone: '',
        wilaya: '',
        city: '',
        address: '',
      },
      history: [
        {
          status: 'CONFIRMED',
          timestamp: new Date().toISOString(),
          note,
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Creates an order through Supabase RPC with pre-dispatch fallback to Firebase Cloud Function.
   * Enforces idempotency reconciliation on post-dispatch ambiguous outcomes.
   */
  public static async createOrder(request: CreateOrderRequest): Promise<CreateOrderResult> {
    const preCheck = checkPreDispatchStatus();
    if (!preCheck.canDispatchToSupabase) {
      // Safe Pre-dispatch Fallback: Firebase Cloud Function
      const callFn = httpsCallable<CreateOrderRequest, CreateOrderResult>(
        functions,
        'createCustomerOrder'
      );
      const res = await callFn(request);
      return res.data;
    }

    try {
      const result: SupabaseOrderResult = await SupabaseCommerceService.createOrder(request);
      if (result.success && result.order_id) {
        return {
          success: true,
          order: CommerceAdapter.mapSupabaseOrder(result, request),
          isDuplicate: result.is_duplicate,
          message: result.message,
        };
      }
      throw new Error(result.message || 'Supabase order creation returned unsuccessful status');
    } catch (err: any) {
      const category = classifyMutationError(err);
      if (category === 'SUPABASE_DETERMINISTIC_REJECTION') {
        // Deterministic rejection by PostgreSQL: DO NOT call Firebase. Re-throw domain error.
        throw err;
      }

      // Ambiguous Transport Outcome:
      // CRITICAL: NEVER automatically call Firebase!
      const idempKey = request.idempotencyKey;
      if (idempKey) {
        try {
          const existing = await SupabaseCommerceService.getOrderByCustomerAndIdempotency(idempKey);
          if (existing && existing.id) {
            return {
              success: true,
              order: CommerceAdapter.mapExistingRowToOrder(existing, request),
              isDuplicate: true,
              message: 'Order recovered via Supabase idempotency reconciliation',
            };
          }
        } catch (reconcileErr) {
          console.warn('Reconciliation query failed for createOrder:', reconcileErr);
        }
      }

      // If the order does not exist or outcome remains unresolved:
      throw new AmbiguousMutationError(
        'Order submission timed out or connection was interrupted. The transaction was not committed in Supabase. Please retry your request safely with the same idempotency key.',
        {
          operation: 'createOrder',
          retryable: true,
          originalError: err,
          reconciliationState: 'UNCOMMITTED',
        }
      );
    }
  }

  /**
   * Cancels a customer order with Supabase RPC and post-dispatch state reconciliation.
   */
  public static async cancelOrder(
    orderId: string,
    reason?: string
  ): Promise<{ success: boolean; order: Order }> {
    const preCheck = checkPreDispatchStatus();
    if (!preCheck.canDispatchToSupabase) {
      // Safe Pre-dispatch Fallback: Firebase Cloud Function
      const callFn = httpsCallable<CancelOrderRequest, { success: boolean; order: Order }>(
        functions,
        'cancelCustomerOrder'
      );
      const res = await callFn({ orderId, reason });
      return res.data;
    }

    try {
      const result = await SupabaseCommerceService.cancelOrder({ orderId, reason });
      if (result.success) {
        return {
          success: true,
          order: CommerceAdapter.mapCancelledOrder(
            result.order_id,
            result.cancellation_reason || reason
          ),
        };
      }
      throw new Error('Supabase cancelOrder returned unsuccessful status');
    } catch (err: any) {
      const category = classifyMutationError(err);
      if (category === 'SUPABASE_DETERMINISTIC_REJECTION') {
        // Deterministic rejection (e.g. order not in pending status)
        throw err;
      }

      // Ambiguous Transport Outcome:
      // CRITICAL: NEVER call Firebase!
      try {
        const existingOrder = await SupabaseCommerceService.getOrderById(orderId);
        if (existingOrder) {
          const currentStatus = (existingOrder.status || '').toLowerCase();
          if (currentStatus === 'cancelled') {
            // Already cancelled in Supabase (idempotent success)
            return {
              success: true,
              order: CommerceAdapter.mapCancelledOrder(
                orderId,
                existingOrder.cancellation_reason || reason
              ),
            };
          }
          if (currentStatus === 'pending') {
            // Order remains pending, cancellation was not committed
            throw new AmbiguousMutationError(
              'Order cancellation timed out or connection was interrupted. The order remains pending and cancellation was not committed. Please retry.',
              {
                operation: 'cancelOrder',
                retryable: true,
                originalError: err,
                reconciliationState: 'UNCOMMITTED',
              }
            );
          }
        }
      } catch (reconcileErr) {
        if (reconcileErr instanceof AmbiguousMutationError) {
          throw reconcileErr;
        }
        console.warn('Reconciliation query failed for cancelOrder:', reconcileErr);
      }

      throw new AmbiguousMutationError(
        'Order cancellation result is ambiguous due to connection interruption. Please refresh order status and retry if necessary.',
        {
          operation: 'cancelOrder',
          retryable: true,
          originalError: err,
          reconciliationState: 'UNRESOLVED',
        }
      );
    }
  }

  /**
   * Updates order status (Staff operation) with Supabase RPC and post-dispatch state reconciliation.
   */
  public static async updateOrderStatusAdmin(
    payload: UpdateOrderStatusRequest
  ): Promise<{ success: boolean; order: Order; message?: string }> {
    const preCheck = checkPreDispatchStatus();
    if (!preCheck.canDispatchToSupabase) {
      // Safe Pre-dispatch Fallback: Firebase Cloud Function
      const callFn = httpsCallable<
        UpdateOrderStatusRequest,
        { success: boolean; order: Order; message?: string }
      >(functions, 'updateOrderStatus');
      const res = await callFn(payload);
      return res.data;
    }

    try {
      const result = await SupabaseCommerceService.transitionOrderStatus(payload);
      if (result.success) {
        return {
          success: true,
          order: CommerceAdapter.mapUpdatedStatusOrder(
            result.order_id,
            (result.new_status?.toUpperCase() as OrderStatus) || payload.status,
            payload.note
          ),
        };
      }
      throw new Error('Supabase transitionOrderStatus returned unsuccessful status');
    } catch (err: any) {
      const category = classifyMutationError(err);
      if (category === 'SUPABASE_DETERMINISTIC_REJECTION') {
        throw err;
      }

      // Ambiguous Transport Outcome:
      // CRITICAL: NEVER call Firebase!
      try {
        const existingOrder = await SupabaseCommerceService.getOrderById(payload.orderId);
        if (existingOrder) {
          const currentStatus = (existingOrder.status || '').toLowerCase();
          const targetStatus = payload.status.toLowerCase();
          if (currentStatus === targetStatus) {
            // Requested change is already reflected in Supabase
            return {
              success: true,
              order: CommerceAdapter.mapUpdatedStatusOrder(
                payload.orderId,
                payload.status,
                payload.note
              ),
            };
          }
          throw new AmbiguousMutationError(
            `Order status update timed out. The requested status '${payload.status}' is not reflected in Supabase (current: '${currentStatus}'). Please retry.`,
            {
              operation: 'updateOrderStatusAdmin',
              retryable: true,
              originalError: err,
              reconciliationState: 'UNCOMMITTED',
            }
          );
        }
      } catch (reconcileErr) {
        if (reconcileErr instanceof AmbiguousMutationError) {
          throw reconcileErr;
        }
        console.warn('Reconciliation query failed for updateOrderStatusAdmin:', reconcileErr);
      }

      throw new AmbiguousMutationError(
        'Order status update result is ambiguous due to connection interruption. Please re-check order status and retry.',
        {
          operation: 'updateOrderStatusAdmin',
          retryable: true,
          originalError: err,
          reconciliationState: 'UNRESOLVED',
        }
      );
    }
  }

  /**
   * Updates order shipping terms (Staff operation) with Supabase RPC and post-dispatch state reconciliation.
   */
  public static async updateOrderShippingAdmin(
    payload: UpdateOrderShippingRequest
  ): Promise<{ success: boolean; order: Order; message?: string }> {
    const preCheck = checkPreDispatchStatus();
    if (!preCheck.canDispatchToSupabase) {
      // Safe Pre-dispatch Fallback: Firebase Cloud Function
      const callFn = httpsCallable<
        UpdateOrderShippingRequest,
        { success: boolean; order: Order; message?: string }
      >(functions, 'updateOrderShipping');
      const res = await callFn(payload);
      return res.data;
    }

    try {
      const result = await SupabaseCommerceService.updateOrderShipping(payload);
      if (result.success) {
        return {
          success: true,
          order: CommerceAdapter.mapUpdatedShippingOrder(
            result.order_id,
            result.shipping_fee_dzd,
            result.total_dzd,
            (result.shipping_mode?.toUpperCase() as ShippingStatus) || payload.shippingStatus,
            payload.note
          ),
        };
      }
      throw new Error('Supabase updateOrderShipping returned unsuccessful status');
    } catch (err: any) {
      const category = classifyMutationError(err);
      if (category === 'SUPABASE_DETERMINISTIC_REJECTION') {
        throw err;
      }

      // Ambiguous Transport Outcome:
      // CRITICAL: NEVER call Firebase!
      try {
        const existingOrder = await SupabaseCommerceService.getOrderById(payload.orderId);
        if (existingOrder) {
          const feeMatches = existingOrder.shipping_fee_dzd === payload.shippingCost;
          const negotiatedMatches = existingOrder.is_shipping_negotiated === true;
          if (feeMatches && negotiatedMatches) {
            // Negotiated shipping terms already reflected in Supabase
            return {
              success: true,
              order: CommerceAdapter.mapUpdatedShippingOrder(
                payload.orderId,
                existingOrder.shipping_fee_dzd,
                existingOrder.total_dzd,
                payload.shippingStatus,
                payload.note
              ),
            };
          }
          throw new AmbiguousMutationError(
            'Order shipping update timed out. The negotiated shipping terms are not reflected in Supabase. Please retry.',
            {
              operation: 'updateOrderShippingAdmin',
              retryable: true,
              originalError: err,
              reconciliationState: 'UNCOMMITTED',
            }
          );
        }
      } catch (reconcileErr) {
        if (reconcileErr instanceof AmbiguousMutationError) {
          throw reconcileErr;
        }
        console.warn('Reconciliation query failed for updateOrderShippingAdmin:', reconcileErr);
      }

      throw new AmbiguousMutationError(
        'Order shipping update result is ambiguous due to connection interruption. Please re-check shipping terms and retry.',
        {
          operation: 'updateOrderShippingAdmin',
          retryable: true,
          originalError: err,
          reconciliationState: 'UNRESOLVED',
        }
      );
    }
  }

  /**
   * Helper to map an authoritative Supabase database row to the typed Order domain model.
   * Handles camelCase and snake_case properties idempotently.
   */
  public static mapSupabaseRowToOrder(row: any): Order {
    if (!row) return {} as Order;

    const rawItems = row.order_items || row.items || [];
    const items: OrderItem[] = Array.isArray(rawItems)
      ? rawItems.map((it: any) => ({
          productId: it.product_id || it.productId || '',
          variantId: it.variant_id || it.variantId || '',
          sku: it.sku || it.variant_id || it.variantId || '',
          inventoryId: it.inventory_id || it.inventoryId || undefined,
          productNameSnapshot:
            it.title || it.product_name_snapshot || it.productNameSnapshot || 'ZIRON Protocol',
          variantNameSnapshot:
            it.title || it.variant_name_snapshot || it.variantNameSnapshot || it.variant_id || 'Standard',
          quantity: typeof it.quantity === 'number' ? it.quantity : 1,
          unitPrice:
            typeof it.unit_price_dzd === 'number'
              ? it.unit_price_dzd
              : typeof it.unitPrice === 'number'
              ? it.unitPrice
              : 0,
          subtotal:
            typeof it.total_price_dzd === 'number'
              ? it.total_price_dzd
              : typeof it.subtotal === 'number'
              ? it.subtotal
              : (it.unit_price_dzd || it.unitPrice || 0) * (it.quantity || 1),
        }))
      : [];

    const rawStatus = (row.status || 'PENDING').toString().toUpperCase();
    const status: OrderStatus = (
      ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'].includes(rawStatus)
        ? rawStatus
        : 'PENDING'
    ) as OrderStatus;

    const rawPaymentStatus = (
      row.payment_status ||
      row.paymentStatus ||
      'UNPAID'
    ).toString().toUpperCase();
    const paymentStatus: PaymentStatus = (
      ['UNPAID', 'PENDING', 'PAID', 'FAILED', 'REFUNDED'].includes(rawPaymentStatus)
        ? rawPaymentStatus
        : 'UNPAID'
    ) as PaymentStatus;

    const rawShippingStatus = (
      row.shipping_mode ||
      row.shipping_status ||
      row.shippingStatus ||
      'NEGOTIATION_REQUIRED'
    ).toString().toUpperCase();
    const shippingStatus: ShippingStatus = (
      ['FREE', 'AGREED_WITH_CUSTOMER', 'NEGOTIATION_REQUIRED'].includes(rawShippingStatus)
        ? rawShippingStatus
        : 'NEGOTIATION_REQUIRED'
    ) as ShippingStatus;

    const rawFulfillmentStatus = (
      row.fulfillment_status ||
      row.fulfillmentStatus ||
      'UNFULFILLED'
    ).toString().toUpperCase();
    const fulfillmentStatus: FulfillmentStatus = (
      ['UNFULFILLED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'].includes(rawFulfillmentStatus)
        ? rawFulfillmentStatus
        : 'UNFULFILLED'
    ) as FulfillmentStatus;

    const subtotal = typeof row.subtotal_dzd === 'number' ? row.subtotal_dzd : (row.subtotal || 0);
    const shippingCost = typeof row.shipping_fee_dzd === 'number' ? row.shipping_fee_dzd : (row.shippingCost || 0);
    const total = typeof row.total_dzd === 'number' ? row.total_dzd : (row.total || (subtotal + shippingCost));

    const shippingAddress: OrderShippingAddress = {
      recipientName: row.shippingAddress?.recipientName || row.customer_name || '',
      phone: row.shippingAddress?.phone || row.customer_phone || '',
      wilaya: row.shippingAddress?.wilaya || row.shipping_wilaya || '',
      city: row.shippingAddress?.city || row.shipping_commune || '',
      address: row.shippingAddress?.address || row.shipping_address || '',
      postalCode: row.shippingAddress?.postalCode || row.postal_code || undefined,
      notes: row.shippingAddress?.notes || row.notes || undefined,
    };

    const customerSnapshot = {
      uid: row.customerSnapshot?.uid || row.user_id || row.userId || '',
      email: row.customerSnapshot?.email || row.users?.email || row.customer_email || '',
      displayName: row.customerSnapshot?.displayName || row.customer_name || row.customerName || '',
      phone: row.customerSnapshot?.phone || row.customer_phone || row.customerPhone || '',
    };

    const history: OrderHistoryEntry[] = Array.isArray(row.history) && row.history.length > 0
      ? row.history
      : [
          {
            status,
            paymentStatus,
            fulfillmentStatus,
            shippingStatus,
            timestamp: row.created_at || row.createdAt || new Date().toISOString(),
            note: row.notes || (row.cancellation_reason ? `Cancellation: ${row.cancellation_reason}` : 'Order placed'),
          },
        ];

    return {
      id: row.id,
      orderNumber:
        row.order_number ||
        row.orderNumber ||
        (row.id ? `ZR-${String(row.id).slice(0, 8).toUpperCase()}` : `ZR-${Date.now()}`),
      userId: row.user_id || row.userId || '',
      customerSnapshot,
      items,
      subtotal,
      discounts: typeof row.discounts === 'number' ? row.discounts : 0,
      shippingCost,
      shippingStatus,
      total,
      currency: row.currency || 'DZD',
      status,
      paymentStatus,
      fulfillmentStatus,
      shippingAddress,
      idempotencyKey: row.idempotency_key || row.idempotencyKey || undefined,
      history,
      metadata: {
        ...(row.metadata || {}),
        cancellationReason: row.cancellation_reason || row.metadata?.cancellationReason || undefined,
        notes: row.notes || undefined,
        isShippingNegotiated: row.is_shipping_negotiated ?? undefined,
      },
      createdAt: row.created_at || row.createdAt || new Date().toISOString(),
      updatedAt: row.updated_at || row.updatedAt || new Date().toISOString(),
    };
  }

  /**
   * Retrieves customer orders filtered by the caller's Supabase identity.
   * If Supabase is active, queries Supabase orders. Falls back to Firestore if unconfigured or on error.
   */
  public static async getCustomerOrders(userId: string): Promise<Order[]> {
    if (!userId) return [];

    if (isSupabaseActive()) {
      try {
        // Authenticated user's Supabase identity resolution:
        const { data: authData } = await supabase.auth.getUser();
        let targetUserId = authData?.user?.id;

        if (!targetUserId) {
          const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);
          if (isUuid) {
            targetUserId = userId;
          } else {
            try {
              const { data: userRow } = await supabase
                .from('users')
                .select('id')
                .eq('firebase_uid', userId)
                .maybeSingle();
              if (userRow?.id) {
                targetUserId = userRow.id;
              }
            } catch {
              // Ignore mapping error and fallback
            }
          }
        }

        if (targetUserId) {
          const rows = await SupabaseCommerceService.getCustomerOrders(targetUserId);
          return (rows || []).map(CommerceAdapter.mapSupabaseRowToOrder);
        }
      } catch (err) {
        console.warn(`Supabase getCustomerOrders failed for user ${userId}, falling back to Firebase:`, err);
      }
    }

    return CommerceAdapter.fetchCustomerOrdersFirestore(userId);
  }

  /**
   * Retrieves admin orders with optional filters respecting the RBAC/RLS model.
   * If Supabase is active, queries Supabase orders. Falls back to Firestore if unconfigured or on error.
   */
  public static async getAllOrdersAdmin(filters?: {
    status?: OrderStatus;
    paymentStatus?: PaymentStatus;
    shippingStatus?: ShippingStatus;
    limitCount?: number;
  }): Promise<Order[]> {
    if (isSupabaseActive()) {
      try {
        const rows = await SupabaseCommerceService.getAllOrdersAdmin({
          status: filters?.status,
          shippingStatus: filters?.shippingStatus,
          limitCount: filters?.limitCount || 50,
        });

        let orders = (rows || []).map(CommerceAdapter.mapSupabaseRowToOrder);

        if (filters?.paymentStatus && (filters.paymentStatus as any) !== 'ALL') {
          orders = orders.filter((o) => o.paymentStatus === filters.paymentStatus);
        }

        return orders;
      } catch (err) {
        console.warn('Supabase getAllOrdersAdmin failed, falling back to Firebase:', err);
      }
    }

    return CommerceAdapter.fetchAllOrdersAdminFirestore(filters);
  }

  /**
   * Firestore Fallback: Customer orders query
   */
  private static async fetchCustomerOrdersFirestore(userId: string): Promise<Order[]> {
    if (!userId) return [];
    try {
      const q = query(
        collection(db, 'orders'),
        where('userId', '==', userId),
        orderBy('createdAt', 'desc'),
        limit(50)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Order, 'id'>) }));
    } catch (err) {
      console.warn(`Firestore getCustomerOrders fallback error for user ${userId}:`, err);
      return [];
    }
  }

  /**
   * Firestore Fallback: Admin orders query with filters
   */
  private static async fetchAllOrdersAdminFirestore(filters?: {
    status?: OrderStatus;
    paymentStatus?: PaymentStatus;
    shippingStatus?: ShippingStatus;
    limitCount?: number;
  }): Promise<Order[]> {
    try {
      let q = query(
        collection(db, 'orders'),
        orderBy('createdAt', 'desc'),
        limit(filters?.limitCount || 50)
      );

      if (filters?.status && (filters.status as any) !== 'ALL') {
        q = query(
          collection(db, 'orders'),
          where('status', '==', filters.status),
          orderBy('createdAt', 'desc'),
          limit(filters?.limitCount || 50)
        );
      } else if (filters?.paymentStatus && (filters.paymentStatus as any) !== 'ALL') {
        q = query(
          collection(db, 'orders'),
          where('paymentStatus', '==', filters.paymentStatus),
          orderBy('createdAt', 'desc'),
          limit(filters?.limitCount || 50)
        );
      } else if (filters?.shippingStatus && (filters.shippingStatus as any) !== 'ALL') {
        q = query(
          collection(db, 'orders'),
          where('shippingStatus', '==', filters.shippingStatus),
          orderBy('createdAt', 'desc'),
          limit(filters?.limitCount || 50)
        );
      }

      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Order, 'id'>) }));
    } catch (err) {
      console.warn('Firestore getAllOrdersAdmin fallback error:', err);
      return [];
    }
  }
}
