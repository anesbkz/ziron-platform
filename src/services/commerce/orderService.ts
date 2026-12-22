import { db, functions } from '@/config/firebase';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  limit,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import {
  Order,
  CreateOrderRequest,
  CreateOrderResult,
  UpdateOrderStatusRequest,
  UpdatePaymentStatusRequest,
  UpdateOrderShippingRequest,
  CancelOrderRequest,
  OrderStatus,
  PaymentStatus,
} from '@/types/commerce';
import { CommerceAdapter } from '@/services/adapter/commerceAdapter';

/**
 * Gets all orders belonging to a specific authenticated customer.
 * Enforces ownership filtering via Application Service Adapter (Supabase with Firebase fallback).
 */
export async function getCustomerOrders(userId: string): Promise<Order[]> {
  return CommerceAdapter.getCustomerOrders(userId);
}

/**
 * Gets a single order by ID
 */
export async function getOrderById(orderId: string): Promise<Order | null> {
  if (!orderId) return null;
  try {
    const ref = doc(db, 'orders', orderId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return { id: snap.id, ...(snap.data() as Omit<Order, 'id'>) };
    }
    // Fallback: lookup by orderNumber (e.g. ZR-2026-XXXX)
    const q = query(collection(db, 'orders'), where('orderNumber', '==', orderId), limit(1));
    const querySnap = await getDocs(q);
    if (!querySnap.empty) {
      const docSnap = querySnap.docs[0];
      return { id: docSnap.id, ...(docSnap.data() as Omit<Order, 'id'>) };
    }
  } catch (err) {
    console.warn(`Error fetching order ${orderId}:`, err);
  }
  return null;
}

/**
 * Creates an order via the Application Service Adapter (Supabase RPC with Firebase fallback).
 * CRITICAL SECURITY INVARIANT:
 * Pricing, totals, stock reservations, idempotency, and audit are all handled on the server.
 */
export async function createOrder(request: CreateOrderRequest): Promise<CreateOrderResult> {
  return CommerceAdapter.createOrder(request);
}

/**
 * Cancels a customer order via the Application Service Adapter.
 */
export async function cancelOrder(orderId: string, reason?: string): Promise<{ success: boolean; order: Order }> {
  return CommerceAdapter.cancelOrder(orderId, reason);
}

/**
 * Checks whether an order can be cancelled by a customer (or staff) under authoritative commerce rules.
 * Customers: only PENDING & UNPAID orders may be cancelled online.
 * Staff: pre-shipped orders (PENDING, CONFIRMED, PROCESSING) may be cancelled with mandatory reason.
 * Terminal states (CANCELLED, SHIPPED, DELIVERED) cannot be cancelled.
 */
export function isOrderCustomerCancellable(
  order: Pick<Order, 'status' | 'paymentStatus'> | null | undefined,
  isStaff: boolean = false
): boolean {
  if (!order) return false;
  if (order.status === 'CANCELLED' || order.status === 'SHIPPED' || order.status === 'DELIVERED') {
    return false;
  }
  if (isStaff) {
    return ['PENDING', 'CONFIRMED', 'PROCESSING'].includes(order.status);
  }
  // Normal customer contract: only PENDING and UNPAID orders
  const isUnpaid = order.paymentStatus === 'UNPAID' || !order.paymentStatus;
  return order.status === 'PENDING' && isUnpaid;
}

/**
 * Admin: Loads all orders with optional status filters via Application Service Adapter (Supabase with Firebase fallback).
 */
export async function getAllOrdersAdmin(filters?: {
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  shippingStatus?: import('@/types/commerce').ShippingStatus;
  limitCount?: number;
}): Promise<Order[]> {
  return CommerceAdapter.getAllOrdersAdmin(filters);
}

/**
 * Admin: Transitions order status via Application Service Adapter
 */
export async function updateOrderStatusAdmin(
  payload: UpdateOrderStatusRequest
): Promise<{ success: boolean; order: Order; message?: string }> {
  return CommerceAdapter.updateOrderStatusAdmin(payload);
}

/**
 * Admin: Transitions payment status
 */
export async function updatePaymentStatusAdmin(
  payload: UpdatePaymentStatusRequest
): Promise<{ success: boolean; order: Order; message?: string }> {
  const callFn = httpsCallable<UpdatePaymentStatusRequest, { success: boolean; order: Order; message?: string }>(
    functions,
    'updatePaymentStatus'
  );
  const result = await callFn(payload);
  return result.data;
}

/**
 * Admin: Updates shipping status and cost via Application Service Adapter
 */
export async function updateOrderShippingAdmin(
  payload: UpdateOrderShippingRequest
): Promise<{ success: boolean; order: Order; message?: string }> {
  return CommerceAdapter.updateOrderShippingAdmin(payload);
}

