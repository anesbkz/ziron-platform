import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  setAdapterBackend,
  getAdapterBackend,
  isSupabaseActive,
  isFirebaseFallbackActive,
} from '@/services/adapter/adapterConfig';
import { CommerceAdapter } from '@/services/adapter/commerceAdapter';
import { ActivationAdapter } from '@/services/adapter/activationAdapter';
import { CertificateAdapter } from '@/services/adapter/certificateAdapter';
import { EntitlementAdapter } from '@/services/adapter/entitlementAdapter';
import { RestartFundAdapter } from '@/services/adapter/restartFundAdapter';
import { SupabaseCommerceService } from '@/services/commerce/supabaseCommerceService';
import {
  AmbiguousMutationError,
  classifyMutationError,
} from '@/services/adapter/errorClassification';
import {
  CreateOrderRequest,
  UpdateOrderStatusRequest,
  UpdateOrderShippingRequest,
} from '@/types/commerce';
import { UserProfile } from '@/types/models';

const mockHttpsCallable = vi.fn();

vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(() => ({})),
  httpsCallable: vi.fn((...args: any[]) => mockHttpsCallable(...args)),
}));

describe('ZIRON Supabase Phase 5 — Frontend Service Adapter Test Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockHttpsCallable.mockReset();
    mockHttpsCallable.mockImplementation((_fn: any, name: string) => {
      return async (payload: any) => ({
        data: {
          success: true,
          order: { id: 'mock-order-id', status: 'PENDING' },
          activationId: 'mock-act-id',
          entitlements: ['COMMUNITY_ACCESS'],
        },
      });
    });
    setAdapterBackend('auto');
  });

  afterEach(() => {
    setAdapterBackend('auto');
  });

  describe('1. Adapter Configuration & Mode Switching', () => {
    it('defaults to auto mode and respects explicit mode overrides', () => {
      setAdapterBackend('supabase');
      expect(getAdapterBackend()).toBe('supabase');
      expect(isSupabaseActive()).toBe(true);
      expect(isFirebaseFallbackActive()).toBe(false);

      setAdapterBackend('firebase');
      expect(getAdapterBackend()).toBe('firebase');
      expect(isSupabaseActive()).toBe(false);
      expect(isFirebaseFallbackActive()).toBe(true);
    });
  });

  describe('2. Commerce Adapter', () => {
    const mockOrderPayload: CreateOrderRequest = {
      items: [{ variantId: 'var-zr-bndl-90c', quantity: 1 }],
      shippingAddress: {
        recipientName: 'Amina Mansouri',
        phone: '0551234567',
        wilaya: '16 - Alger',
        city: 'Bab Ezzouar',
        address: 'Cité 8 Mai 1945',
      },
      idempotencyKey: 'order_test_123',
    };

    it('delegates createOrder to Supabase when Supabase is active', async () => {
      setAdapterBackend('supabase');
      const supabaseSpy = vi.spyOn(SupabaseCommerceService, 'createOrder').mockResolvedValueOnce({
        success: true,
        order_id: 'ord-uuid-12345',
        order_number: 'ZR-2026-0001',
        status: 'pending',
        subtotal_dzd: 22000,
        shipping_fee_dzd: 0,
        total_dzd: 22000,
        shipping_mode: 'free',
        is_shipping_negotiated: true,
      });

      const res = await CommerceAdapter.createOrder(mockOrderPayload);
      expect(supabaseSpy).toHaveBeenCalledWith(mockOrderPayload);
      expect(res.success).toBe(true);
      expect(res.order.id).toBe('ord-uuid-12345');
      expect(res.order.orderNumber).toBe('ZR-2026-0001');
      expect(res.order.total).toBe(22000);
      expect(res.order.subtotal).toBe(22000);
      expect(res.order.shippingCost).toBe(0);
      expect(res.order.status).toBe('PENDING');
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('delegates cancelOrder to Supabase when active', async () => {
      setAdapterBackend('supabase');
      const cancelSpy = vi.spyOn(SupabaseCommerceService, 'cancelOrder').mockResolvedValueOnce({
        success: true,
        order_id: 'ord-uuid-12345',
        status: 'cancelled',
        cancellation_reason: 'Customer requested cancellation',
      });

      const res = await CommerceAdapter.cancelOrder('ord-uuid-12345', 'Customer requested cancellation');
      expect(cancelSpy).toHaveBeenCalledWith({
        orderId: 'ord-uuid-12345',
        reason: 'Customer requested cancellation',
      });
      expect(res.success).toBe(true);
      expect(res.order.id).toBe('ord-uuid-12345');
      expect(res.order.status).toBe('CANCELLED');
      expect(res.order.metadata?.cancellationReason).toBe('Customer requested cancellation');
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('delegates updateOrderStatusAdmin to Supabase when active', async () => {
      setAdapterBackend('supabase');
      const transitionSpy = vi.spyOn(SupabaseCommerceService, 'transitionOrderStatus').mockResolvedValueOnce({
        success: true,
        order_id: 'ord-uuid-12345',
        previous_status: 'pending',
        new_status: 'confirmed',
      });

      const payload: UpdateOrderStatusRequest = {
        orderId: 'ord-uuid-12345',
        status: 'CONFIRMED',
        note: 'Customer confirmed via telephone',
      };

      const res = await CommerceAdapter.updateOrderStatusAdmin(payload);
      expect(transitionSpy).toHaveBeenCalledWith(payload);
      expect(res.success).toBe(true);
      expect(res.order.id).toBe('ord-uuid-12345');
      expect(res.order.status).toBe('CONFIRMED');
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('delegates updateOrderShippingAdmin to Supabase when active', async () => {
      setAdapterBackend('supabase');
      const shippingSpy = vi.spyOn(SupabaseCommerceService, 'updateOrderShipping').mockResolvedValueOnce({
        success: true,
        order_id: 'ord-uuid-12345',
        shipping_mode: 'NEGOTIATION_REQUIRED',
        shipping_fee_dzd: 600,
        total_dzd: 8600,
        is_shipping_negotiated: true,
      });

      const payload: UpdateOrderShippingRequest = {
        orderId: 'ord-uuid-12345',
        shippingStatus: 'STANDARD',
        shippingCost: 600,
        note: 'Agreed 600 DZD delivery to Oran',
      };

      const res = await CommerceAdapter.updateOrderShippingAdmin(payload);
      expect(shippingSpy).toHaveBeenCalledWith(payload);
      expect(res.success).toBe(true);
      expect(res.order.id).toBe('ord-uuid-12345');
      expect(res.order.shippingCost).toBe(600);
      expect(res.order.total).toBe(8600);
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });
  });

  describe('3. Product Code Activation Adapter', () => {
    const mockUser: UserProfile = {
      uid: 'user-algeria-456',
      email: 'student@ziron.bio',
      displayName: 'Yacine Djebbar',
      roles: ['CUSTOMER'],
      createdAt: '2026-10-13T00:00:00Z',
    };

    it('delegates activateProductCode to Supabase and maps granted entitlements', async () => {
      setAdapterBackend('supabase');
      const activateSpy = vi.spyOn(SupabaseCommerceService, 'activateProductCode').mockResolvedValueOnce({
        success: true,
        code_id: 'pc-uuid-999',
        qualifying_container_count: 3,
        community_access: true,
        school_access: true,
        new_community_granted: false,
        new_school_granted: true,
      });

      const res = await ActivationAdapter.activateProductCode('ZR-BNDL-TEST-0001', mockUser);
      expect(activateSpy).toHaveBeenCalledWith('ZR-BNDL-TEST-0001');
      expect(res.activation.id).toBe('pc-uuid-999');
      expect(res.activation.code).toBe('ZR-BNDL-TEST-0001');
      expect(res.activation.entitlementsGranted).toContain('COMMUNITY_ACCESS');
      expect(res.activation.entitlementsGranted).toContain('SCHOOL_ACCESS');
      expect(res.entitlements).toHaveLength(2);
      expect(res.entitlements.some((e) => e.entitlementType === 'SCHOOL_ACCESS')).toBe(true);
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('re-throws validation/business errors directly when Supabase rejects already-claimed codes', async () => {
      setAdapterBackend('supabase');
      const error: any = new Error('Product code has already been claimed');
      error.code = 'P0001';
      error.status = 400;
      vi.spyOn(SupabaseCommerceService, 'activateProductCode').mockRejectedValueOnce(error);

      await expect(
        ActivationAdapter.activateProductCode('ZR-ALREADY-USED', mockUser)
      ).rejects.toThrow(/already been claimed/);
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });
  });

  describe('4. Certificate Public Verification Adapter', () => {
    it('delegates public certificate verification to Supabase exact lookup', async () => {
      setAdapterBackend('supabase');
      const certSpy = vi.spyOn(SupabaseCommerceService, 'verifyCertificatePublic').mockResolvedValueOnce([
        {
          certificate_number: 'ZR-CERT-2026-9001',
          student_display_name: 'Dr. Amina Benali',
          course_title: 'ZIRON Restart Foundations Protocol',
          issue_date: '2026-10-10',
          status: 'active',
        },
      ]);

      const res = await CertificateAdapter.verifyCertificatePublic('ZR-CERT-2026-9001');
      expect(certSpy).toHaveBeenCalledWith('ZR-CERT-2026-9001');
      expect(res.isValid).toBe(true);
      expect(res.status).toBe('ACTIVE');
      expect(res.isRevoked).toBe(false);
      expect(res.recipientName).toBe('Dr. Amina Benali');
      expect(res.courseTitle).toBe('ZIRON Restart Foundations Protocol');
      expect(res.certificateNumber).toBe('ZR-CERT-2026-9001');
      expect(res.educationalDisclaimer).toContain('educational completion credentials only');
    });

    it('correctly reports revoked status when returned by Supabase', async () => {
      setAdapterBackend('supabase');
      vi.spyOn(SupabaseCommerceService, 'verifyCertificatePublic').mockResolvedValueOnce([
        {
          certificate_number: 'ZR-CERT-REVOKED-11',
          student_display_name: 'Former Student',
          course_title: 'Ethics in Neurochemistry',
          issue_date: '2026-08-01',
          status: 'revoked',
        },
      ]);

      const res = await CertificateAdapter.verifyCertificatePublic('ZR-CERT-REVOKED-11');
      expect(res.isValid).toBe(true);
      expect(res.status).toBe('REVOKED');
      expect(res.isRevoked).toBe(true);
    });
  });

  describe('5. Entitlement & Restart Fund Adapters', () => {
    it('delegates getMyEntitlements to Supabase when active', async () => {
      setAdapterBackend('supabase');
      const entSpy = vi.spyOn(SupabaseCommerceService, 'getMyEntitlements').mockResolvedValue([
        {
          entitlement_type: 'COMMUNITY_ACCESS',
          is_active: true,
          expires_at: null,
          source: 'container_activation_1',
        },
        {
          entitlement_type: 'SCHOOL_ACCESS',
          is_active: true,
          expires_at: null,
          source: 'container_activation_3',
        },
      ]);

      const entitlements = await EntitlementAdapter.getUserEntitlements('user-123');
      expect(entSpy).toHaveBeenCalled();
      expect(entitlements).toHaveLength(2);
      expect(entitlements[0].entitlementType).toBe('COMMUNITY_ACCESS');
      expect(entitlements[1].entitlementType).toBe('SCHOOL_ACCESS');

      const hasSchool = await EntitlementAdapter.hasActiveEntitlement('user-123', 'SCHOOL_ACCESS');
      expect(hasSchool).toBe(true);
    });

    it('delegates getRestartFundStats to Supabase public aggregate stats RPC', async () => {
      setAdapterBackend('supabase');
      const statsSpy = vi.spyOn(SupabaseCommerceService, 'getRestartFundStats').mockResolvedValueOnce({
        total_contributed_dzd: 45000,
        delivered_orders_count: 90,
      });

      const stats = await RestartFundAdapter.getRestartFundStats();
      expect(statsSpy).toHaveBeenCalled();
      expect(stats.totalContributedDzd).toBe(45000);
      expect(stats.deliveredOrdersCount).toBe(90);
    });
  });

  describe('6. Mutation Ambiguity & Safe Fallback Security Patch (Section 10 Focused Tests)', () => {
    const mockOrderPayload: CreateOrderRequest = {
      items: [{ variantId: 'var-zr-bndl-90c', quantity: 1 }],
      shippingAddress: {
        recipientName: 'Kamel Zerrouki',
        phone: '0661234567',
        wilaya: '31 - Oran',
        city: 'Oran',
        address: 'Front de Mer',
      },
      idempotencyKey: 'idemp-ambiguity-test-001',
    };

    const mockCustomer: UserProfile = {
      uid: 'customer-uid-99',
      email: 'customer@ziron.bio',
      displayName: 'Kamel Zerrouki',
      roles: ['CUSTOMER'],
      createdAt: '2026-10-13T00:00:00Z',
    };

    it('A. Supabase not configured → Firebase fallback allowed', async () => {
      setAdapterBackend('firebase');
      const supabaseSpy = vi.spyOn(SupabaseCommerceService, 'createOrder');

      const res = await CommerceAdapter.createOrder(mockOrderPayload);
      expect(supabaseSpy).not.toHaveBeenCalled();
      expect(mockHttpsCallable).toHaveBeenCalledWith(expect.anything(), 'createCustomerOrder');
      expect(res.success).toBe(true);
    });

    it('B. Explicit Firebase mode → Firebase used', async () => {
      setAdapterBackend('firebase');
      const supabaseSpy = vi.spyOn(SupabaseCommerceService, 'activateProductCode');

      const res = await ActivationAdapter.activateProductCode('ZR-TEST-FIREBASE-MODE', mockCustomer);
      expect(supabaseSpy).not.toHaveBeenCalled();
      expect(mockHttpsCallable).toHaveBeenCalledWith(expect.anything(), 'activateContainerCode');
      expect(res.activation.id).toBe('mock-act-id');
    });

    it('C. Supabase mutation succeeds → Firebase not called', async () => {
      setAdapterBackend('supabase');
      vi.spyOn(SupabaseCommerceService, 'createOrder').mockResolvedValueOnce({
        success: true,
        order_id: 'ord-supa-success',
        order_number: 'ZR-2026-SUCCESS',
        subtotal_dzd: 22000,
        total_dzd: 22000,
      });

      const res = await CommerceAdapter.createOrder(mockOrderPayload);
      expect(res.success).toBe(true);
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('D. Supabase deterministic rejection → Firebase not called', async () => {
      setAdapterBackend('supabase');
      const deterministicError: any = new Error('Insufficient inventory for 3-month bundle variant');
      deterministicError.code = 'P0001';
      deterministicError.status = 400;
      vi.spyOn(SupabaseCommerceService, 'createOrder').mockRejectedValueOnce(deterministicError);

      await expect(CommerceAdapter.createOrder(mockOrderPayload)).rejects.toThrow(
        /Insufficient inventory/
      );
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('E. Supabase network timeout after dispatch → Firebase NOT called', async () => {
      setAdapterBackend('supabase');
      const timeoutErr: any = new Error('Gateway Timeout');
      timeoutErr.name = 'TimeoutError';
      timeoutErr.status = 504;
      vi.spyOn(SupabaseCommerceService, 'createOrder').mockRejectedValueOnce(timeoutErr);
      vi.spyOn(SupabaseCommerceService, 'getOrderByCustomerAndIdempotency').mockResolvedValueOnce(null);

      await expect(CommerceAdapter.createOrder(mockOrderPayload)).rejects.toThrow(
        AmbiguousMutationError
      );
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('F. Supabase connection reset after dispatch → Firebase NOT called', async () => {
      setAdapterBackend('supabase');
      const connResetErr: any = new Error('Connection reset by peer');
      connResetErr.code = 'ECONNRESET';
      vi.spyOn(SupabaseCommerceService, 'createOrder').mockRejectedValueOnce(connResetErr);
      vi.spyOn(SupabaseCommerceService, 'getOrderByCustomerAndIdempotency').mockResolvedValueOnce(null);

      await expect(CommerceAdapter.createOrder(mockOrderPayload)).rejects.toThrow(
        AmbiguousMutationError
      );
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('G. createOrder ambiguous result → idempotency reconciliation', async () => {
      setAdapterBackend('supabase');
      const fetchFailedErr: any = new TypeError('Failed to fetch');
      vi.spyOn(SupabaseCommerceService, 'createOrder').mockRejectedValueOnce(fetchFailedErr);

      // Reconciled: Order was committed before client socket disconnected
      vi.spyOn(SupabaseCommerceService, 'getOrderByCustomerAndIdempotency').mockResolvedValueOnce({
        id: 'ord-reconciled-uuid',
        order_number: 'ZR-2026-RECON',
        subtotal_dzd: 22000,
        shipping_fee_dzd: 0,
        total_dzd: 22000,
        shipping_mode: 'free',
        status: 'pending',
      });

      const res = await CommerceAdapter.createOrder(mockOrderPayload);
      expect(res.success).toBe(true);
      expect(res.isDuplicate).toBe(true);
      expect(res.order.id).toBe('ord-reconciled-uuid');
      expect(res.order.orderNumber).toBe('ZR-2026-RECON');
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('H. cancelOrder ambiguous result → Supabase state reconciliation', async () => {
      setAdapterBackend('supabase');

      // Subtest H1: Cancellation already reflected in Supabase
      const abortErr: any = new Error('The user aborted a request.');
      abortErr.name = 'AbortError';
      vi.spyOn(SupabaseCommerceService, 'cancelOrder').mockRejectedValueOnce(abortErr);
      vi.spyOn(SupabaseCommerceService, 'getOrderById').mockResolvedValueOnce({
        id: 'ord-cancel-1',
        status: 'cancelled',
        cancellation_reason: 'Changed mind',
      });

      const res = await CommerceAdapter.cancelOrder('ord-cancel-1', 'Changed mind');
      expect(res.success).toBe(true);
      expect(res.order.status).toBe('CANCELLED');
      expect(mockHttpsCallable).not.toHaveBeenCalled();

      // Subtest H2: Cancellation uncommitted (status remains pending)
      const timeoutErr: any = new Error('Network timeout');
      timeoutErr.code = 'ETIMEDOUT';
      vi.spyOn(SupabaseCommerceService, 'cancelOrder').mockRejectedValueOnce(timeoutErr);
      vi.spyOn(SupabaseCommerceService, 'getOrderById').mockResolvedValueOnce({
        id: 'ord-cancel-2',
        status: 'pending',
      });

      await expect(CommerceAdapter.cancelOrder('ord-cancel-2', 'Reason')).rejects.toThrow(
        AmbiguousMutationError
      );
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('I. updateOrderStatus ambiguous result → Supabase state reconciliation', async () => {
      setAdapterBackend('supabase');

      const connErr: any = new Error('Connection timeout');
      connErr.code = 'UND_ERR_CONNECT_TIMEOUT';
      vi.spyOn(SupabaseCommerceService, 'transitionOrderStatus').mockRejectedValueOnce(connErr);

      // Reconciled: Order already transitioned to CONFIRMED
      vi.spyOn(SupabaseCommerceService, 'getOrderById').mockResolvedValueOnce({
        id: 'ord-admin-1',
        status: 'confirmed',
      });

      const res = await CommerceAdapter.updateOrderStatusAdmin({
        orderId: 'ord-admin-1',
        status: 'CONFIRMED',
        note: 'Staff confirmed',
      });

      expect(res.success).toBe(true);
      expect(res.order.status).toBe('CONFIRMED');
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('J. updateOrderShipping ambiguous result → Supabase state reconciliation', async () => {
      setAdapterBackend('supabase');

      const netErr: any = new Error('Network error');
      vi.spyOn(SupabaseCommerceService, 'updateOrderShipping').mockRejectedValueOnce(netErr);

      // Reconciled: Order shipping fee 600 DZD and negotiated flag reflected
      vi.spyOn(SupabaseCommerceService, 'getOrderById').mockResolvedValueOnce({
        id: 'ord-shipping-1',
        shipping_fee_dzd: 600,
        total_dzd: 8600,
        is_shipping_negotiated: true,
      });

      const res = await CommerceAdapter.updateOrderShippingAdmin({
        orderId: 'ord-shipping-1',
        shippingCost: 600,
        shippingStatus: 'STANDARD',
        note: 'Negotiated fee',
      });

      expect(res.success).toBe(true);
      expect(res.order.shippingCost).toBe(600);
      expect(res.order.total).toBe(8600);
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('K. activateProductCode ambiguous result → Supabase code reconciliation', async () => {
      setAdapterBackend('supabase');

      // Subtest K1: Code claimed by current user -> idempotent success
      const timeoutErr: any = new Error('Request timed out');
      timeoutErr.name = 'TimeoutError';
      vi.spyOn(SupabaseCommerceService, 'activateProductCode').mockRejectedValueOnce(timeoutErr);
      vi.spyOn(SupabaseCommerceService, 'reconcileProductCodeStatus').mockResolvedValueOnce({
        status: 'CLAIMED_BY_CURRENT_USER',
        code_id: 'code-reconciled-uuid',
        claimed_at: '2026-10-13T12:00:00Z',
        qualifying_container_count: 3,
      });

      const res = await ActivationAdapter.activateProductCode('ZR-TEST-AMBIGUOUS-01', mockCustomer);
      expect(res.activation.id).toBe('code-reconciled-uuid');
      expect(res.entitlements.some((e) => e.entitlementType === 'COMMUNITY_ACCESS')).toBe(true);
      expect(res.entitlements.some((e) => e.entitlementType === 'SCHOOL_ACCESS')).toBe(true);
      expect(mockHttpsCallable).not.toHaveBeenCalled();

      // Subtest K2: Code claimed by another user -> security error
      vi.spyOn(SupabaseCommerceService, 'activateProductCode').mockRejectedValueOnce(new Error('Connection reset'));
      vi.spyOn(SupabaseCommerceService, 'reconcileProductCodeStatus').mockResolvedValueOnce({
        status: 'CLAIMED_BY_ANOTHER_USER',
      });

      await expect(
        ActivationAdapter.activateProductCode('ZR-TEST-CLAIMED-OTHER', mockCustomer)
      ).rejects.toThrow(/already been claimed/);
      expect(mockHttpsCallable).not.toHaveBeenCalled();

      // Subtest K3: Code remains unclaimed -> safe retryable error
      vi.spyOn(SupabaseCommerceService, 'activateProductCode').mockRejectedValueOnce(new Error('Fetch failed'));
      vi.spyOn(SupabaseCommerceService, 'reconcileProductCodeStatus').mockResolvedValueOnce({
        status: 'UNCLAIMED',
      });

      await expect(
        ActivationAdapter.activateProductCode('ZR-TEST-UNCLAIMED', mockCustomer)
      ).rejects.toThrow(AmbiguousMutationError);
      expect(mockHttpsCallable).not.toHaveBeenCalled();
    });

    it('L. read-only failure → Firebase fallback remains available', async () => {
      setAdapterBackend('supabase');
      // Supabase RPC fails with transport error
      vi.spyOn(SupabaseCommerceService, 'verifyCertificatePublic').mockRejectedValueOnce(
        new Error('Network transport interruption')
      );

      mockHttpsCallable.mockImplementationOnce((_fn: any, name: string) => {
        return async () => ({
          data: {
            isValid: true,
            status: 'ACTIVE',
            certificateNumber: 'ZR-CERT-FALLBACK-1',
            recipientName: 'Sara Touati',
            courseTitle: 'ZIRON Restart Foundations Protocol',
            issuer: 'ZIRON Restart School',
          },
        });
      });

      const res = await CertificateAdapter.verifyCertificatePublic('ZR-CERT-FALLBACK-1');
      expect(mockHttpsCallable).toHaveBeenCalledWith(expect.anything(), 'verifyCertificate');
      expect(res.isValid).toBe(true);
      expect(res.recipientName).toBe('Sara Touati');
    });
  });
});
