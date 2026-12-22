import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  setAdapterBackend,
  getAdapterBackend,
} from '@/services/adapter/adapterConfig';
import { CommerceAdapter } from '@/services/adapter/commerceAdapter';
import {
  getCustomerOrders,
  getAllOrdersAdmin,
} from '@/services/commerce/orderService';
import { SupabaseCommerceService } from '@/services/commerce/supabaseCommerceService';
import { supabase } from '@/config/supabase';
import { Order } from '@/types/commerce';

const mockFirestoreGetDocs = vi.fn();
const mockFirestoreQuery = vi.fn();
const mockFirestoreCollection = vi.fn();
const mockFirestoreWhere = vi.fn();
const mockFirestoreOrderBy = vi.fn();
const mockFirestoreLimit = vi.fn();

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: (...args: any[]) => mockFirestoreCollection(...args),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: (...args: any[]) => mockFirestoreGetDocs(...args),
  query: (...args: any[]) => mockFirestoreQuery(...args),
  where: (...args: any[]) => mockFirestoreWhere(...args),
  orderBy: (...args: any[]) => mockFirestoreOrderBy(...args),
  limit: (...args: any[]) => mockFirestoreLimit(...args),
}));

describe('ZIRON Supabase Order Reads Migration Test Suite', () => {
  const sampleSupabaseOrderRow = {
    id: 'f87b2e34-5821-4f92-a1b7-98c4f0312345',
    order_number: 'ZR-2026-9901',
    user_id: 'a1234567-89ab-cdef-0123-456789abcdef',
    status: 'pending',
    subtotal_dzd: 16000,
    shipping_fee_dzd: 600,
    total_dzd: 16600,
    shipping_mode: 'NEGOTIATION_REQUIRED',
    is_shipping_negotiated: true,
    customer_name: 'Karim Boukhalfa',
    customer_phone: '0555123456',
    shipping_wilaya: '16 - Alger',
    shipping_commune: 'Hydra',
    shipping_address: 'Rue des Frères Ouddak, Villa 12',
    idempotency_key: 'idemp-test-9901',
    cancellation_reason: null,
    notes: 'Please call before delivery',
    created_at: '2026-10-14T10:00:00.000Z',
    updated_at: '2026-10-14T10:05:00.000Z',
    order_items: [
      {
        id: 'item-uuid-001',
        order_id: 'f87b2e34-5821-4f92-a1b7-98c4f0312345',
        product_id: 'prod-ziron-capsules',
        variant_id: 'var-zr-60c',
        sku: 'SKU-ZR-60C',
        title: 'ZIRON 60 Capsules',
        unit_price_dzd: 8000,
        quantity: 2,
        total_price_dzd: 16000,
        created_at: '2026-10-14T10:00:00.000Z',
      },
    ],
  };

  const sampleFirestoreOrder: Order = {
    id: 'firestore-ord-111',
    orderNumber: 'ZR-2026-8801',
    userId: 'firebase-user-999',
    customerSnapshot: {
      uid: 'firebase-user-999',
      email: 'customer@ziron.dz',
      displayName: 'Yacine Meziane',
      phone: '0560112233',
    },
    items: [
      {
        productId: 'prod-ziron-capsules',
        variantId: 'var-zr-30c',
        sku: 'SKU-ZR-30C',
        productNameSnapshot: 'ZIRON 30 Capsules',
        variantNameSnapshot: '30 Capsules Standard',
        quantity: 1,
        unitPrice: 8000,
        subtotal: 8000,
      },
    ],
    subtotal: 8000,
    discounts: 0,
    shippingCost: 0,
    shippingStatus: 'FREE',
    total: 8000,
    currency: 'DZD',
    status: 'CONFIRMED',
    paymentStatus: 'UNPAID',
    fulfillmentStatus: 'UNFULFILLED',
    shippingAddress: {
      recipientName: 'Yacine Meziane',
      phone: '0560112233',
      wilaya: '31 - Oran',
      city: 'Es Senia',
      address: 'Lotissement El Bahia',
    },
    history: [
      {
        status: 'CONFIRMED',
        timestamp: '2026-10-12T08:00:00.000Z',
        note: 'Order confirmed',
      },
    ],
    createdAt: '2026-10-12T08:00:00.000Z',
    updatedAt: '2026-10-12T08:30:00.000Z',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    mockFirestoreGetDocs.mockReset();
    mockFirestoreGetDocs.mockResolvedValue({
      docs: [
        {
          id: sampleFirestoreOrder.id,
          data: () => {
            const { id, ...rest } = sampleFirestoreOrder;
            return rest;
          },
        },
      ],
    });
    setAdapterBackend('auto');
  });

  afterEach(() => {
    setAdapterBackend('auto');
  });

  describe('1. mapSupabaseRowToOrder — Comprehensive Data Shape Mapping', () => {
    it('correctly maps all Supabase snake_case columns to the canonical Order domain interface', () => {
      const order = CommerceAdapter.mapSupabaseRowToOrder(sampleSupabaseOrderRow);

      expect(order.id).toBe('f87b2e34-5821-4f92-a1b7-98c4f0312345');
      expect(order.orderNumber).toBe('ZR-2026-9901');
      expect(order.userId).toBe('a1234567-89ab-cdef-0123-456789abcdef');
      expect(order.status).toBe('PENDING');
      expect(order.paymentStatus).toBe('UNPAID');
      expect(order.fulfillmentStatus).toBe('UNFULFILLED');
      expect(order.subtotal).toBe(16000);
      expect(order.shippingCost).toBe(600);
      expect(order.shippingStatus).toBe('NEGOTIATION_REQUIRED');
      expect(order.total).toBe(16600);
      expect(order.currency).toBe('DZD');
      expect(order.createdAt).toBe('2026-10-14T10:00:00.000Z');
      expect(order.updatedAt).toBe('2026-10-14T10:05:00.000Z');

      // Customer Snapshot
      expect(order.customerSnapshot.uid).toBe('a1234567-89ab-cdef-0123-456789abcdef');
      expect(order.customerSnapshot.displayName).toBe('Karim Boukhalfa');
      expect(order.customerSnapshot.phone).toBe('0555123456');

      // Shipping Address
      expect(order.shippingAddress.recipientName).toBe('Karim Boukhalfa');
      expect(order.shippingAddress.phone).toBe('0555123456');
      expect(order.shippingAddress.wilaya).toBe('16 - Alger');
      expect(order.shippingAddress.city).toBe('Hydra');
      expect(order.shippingAddress.address).toBe('Rue des Frères Ouddak, Villa 12');
      expect(order.shippingAddress.notes).toBe('Please call before delivery');

      // Order Items
      expect(order.items).toHaveLength(1);
      const item = order.items[0];
      expect(item.productId).toBe('prod-ziron-capsules');
      expect(item.variantId).toBe('var-zr-60c');
      expect(item.sku).toBe('SKU-ZR-60C');
      expect(item.productNameSnapshot).toBe('ZIRON 60 Capsules');
      expect(item.quantity).toBe(2);
      expect(item.unitPrice).toBe(8000);
      expect(item.subtotal).toBe(16000);

      // Metadata
      expect(order.metadata?.isShippingNegotiated).toBe(true);
      expect(order.metadata?.notes).toBe('Please call before delivery');
    });

    it('gracefully handles empty, partial, or fallback inputs', () => {
      const emptyOrder = CommerceAdapter.mapSupabaseRowToOrder(null);
      expect(emptyOrder).toBeDefined();

      const partialOrder = CommerceAdapter.mapSupabaseRowToOrder({
        id: '123e4567-e89b-12d3-a456-426614174000',
        customer_name: 'Test Customer',
      });
      expect(partialOrder.id).toBe('123e4567-e89b-12d3-a456-426614174000');
      expect(partialOrder.status).toBe('PENDING');
      expect(partialOrder.total).toBe(0);
      expect(partialOrder.items).toEqual([]);
      expect(partialOrder.shippingAddress.recipientName).toBe('Test Customer');
    });
  });

  describe('2. getCustomerOrders — Authenticated Supabase Identity & Fallbacks', () => {
    it('queries Supabase when active using caller authenticated identity from Supabase Auth', async () => {
      setAdapterBackend('supabase');

      // Mock Supabase Auth returning current authenticated user
      vi.spyOn(supabase.auth, 'getUser').mockResolvedValueOnce({
        data: {
          user: {
            id: 'a1234567-89ab-cdef-0123-456789abcdef',
            email: 'karim@ziron.dz',
          } as any,
        },
        error: null,
      });

      const getCustomerOrdersSpy = vi
        .spyOn(SupabaseCommerceService, 'getCustomerOrders')
        .mockResolvedValueOnce([sampleSupabaseOrderRow]);

      const orders = await getCustomerOrders('a1234567-89ab-cdef-0123-456789abcdef');

      expect(getCustomerOrdersSpy).toHaveBeenCalledWith('a1234567-89ab-cdef-0123-456789abcdef');
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe('f87b2e34-5821-4f92-a1b7-98c4f0312345');
      expect(orders[0].orderNumber).toBe('ZR-2026-9901');
      expect(mockFirestoreGetDocs).not.toHaveBeenCalled();
    });

    it('resolves UUID directly if Supabase Auth session is absent', async () => {
      setAdapterBackend('supabase');

      vi.spyOn(supabase.auth, 'getUser').mockResolvedValueOnce({
        data: { user: null },
        error: null,
      });

      const getCustomerOrdersSpy = vi
        .spyOn(SupabaseCommerceService, 'getCustomerOrders')
        .mockResolvedValueOnce([sampleSupabaseOrderRow]);

      const validUuid = 'a1234567-89ab-cdef-0123-456789abcdef';
      const orders = await getCustomerOrders(validUuid);

      expect(getCustomerOrdersSpy).toHaveBeenCalledWith(validUuid);
      expect(orders).toHaveLength(1);
    });

    it('falls back to Firestore when backend target is set to firebase', async () => {
      setAdapterBackend('firebase');

      const supabaseSpy = vi.spyOn(SupabaseCommerceService, 'getCustomerOrders');

      const orders = await getCustomerOrders('firebase-user-999');

      expect(supabaseSpy).not.toHaveBeenCalled();
      expect(mockFirestoreGetDocs).toHaveBeenCalled();
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe(sampleFirestoreOrder.id);
      expect(orders[0].orderNumber).toBe(sampleFirestoreOrder.orderNumber);
    });

    it('falls back to Firestore when Supabase query encounters a network/transport error', async () => {
      setAdapterBackend('supabase');

      vi.spyOn(supabase.auth, 'getUser').mockResolvedValueOnce({
        data: {
          user: { id: 'a1234567-89ab-cdef-0123-456789abcdef' } as any,
        },
        error: null,
      });

      vi.spyOn(SupabaseCommerceService, 'getCustomerOrders').mockRejectedValueOnce(
        new Error('Failed to fetch from Supabase: connection reset')
      );

      const orders = await getCustomerOrders('a1234567-89ab-cdef-0123-456789abcdef');

      expect(mockFirestoreGetDocs).toHaveBeenCalled();
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe(sampleFirestoreOrder.id);
    });

    it('returns empty array when passed an empty user id', async () => {
      const orders = await getCustomerOrders('');
      expect(orders).toEqual([]);
      expect(mockFirestoreGetDocs).not.toHaveBeenCalled();
    });
  });

  describe('3. getAllOrdersAdmin — Admin RBAC & Filter Governance', () => {
    it('queries Supabase with status and shippingStatus filters when active', async () => {
      setAdapterBackend('supabase');

      const getAllOrdersSpy = vi
        .spyOn(SupabaseCommerceService, 'getAllOrdersAdmin')
        .mockResolvedValueOnce([sampleSupabaseOrderRow]);

      const orders = await getAllOrdersAdmin({
        status: 'PENDING',
        shippingStatus: 'NEGOTIATION_REQUIRED',
        limitCount: 25,
      });

      expect(getAllOrdersSpy).toHaveBeenCalledWith({
        status: 'PENDING',
        shippingStatus: 'NEGOTIATION_REQUIRED',
        limitCount: 25,
      });
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe('f87b2e34-5821-4f92-a1b7-98c4f0312345');
      expect(orders[0].status).toBe('PENDING');
      expect(mockFirestoreGetDocs).not.toHaveBeenCalled();
    });

    it('applies paymentStatus filter correctly', async () => {
      setAdapterBackend('supabase');

      vi.spyOn(SupabaseCommerceService, 'getAllOrdersAdmin').mockResolvedValueOnce([
        sampleSupabaseOrderRow,
      ]);

      // Filter by PAID should filter out our UNPAID sample order
      const paidOrders = await getAllOrdersAdmin({
        paymentStatus: 'PAID',
      });
      expect(paidOrders).toHaveLength(0);

      // Filter by UNPAID should retain it
      vi.spyOn(SupabaseCommerceService, 'getAllOrdersAdmin').mockResolvedValueOnce([
        sampleSupabaseOrderRow,
      ]);
      const unpaidOrders = await getAllOrdersAdmin({
        paymentStatus: 'UNPAID',
      });
      expect(unpaidOrders).toHaveLength(1);
    });

    it('falls back to Firestore when backend target is set to firebase', async () => {
      setAdapterBackend('firebase');

      const supabaseSpy = vi.spyOn(SupabaseCommerceService, 'getAllOrdersAdmin');

      const orders = await getAllOrdersAdmin({
        status: 'CONFIRMED',
        limitCount: 10,
      });

      expect(supabaseSpy).not.toHaveBeenCalled();
      expect(mockFirestoreGetDocs).toHaveBeenCalled();
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe(sampleFirestoreOrder.id);
    });

    it('falls back to Firestore when Supabase admin query fails', async () => {
      setAdapterBackend('supabase');

      vi.spyOn(SupabaseCommerceService, 'getAllOrdersAdmin').mockRejectedValueOnce(
        new Error('Permission denied or network failure')
      );

      const orders = await getAllOrdersAdmin({ limitCount: 50 });

      expect(mockFirestoreGetDocs).toHaveBeenCalled();
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe(sampleFirestoreOrder.id);
    });
  });
});
