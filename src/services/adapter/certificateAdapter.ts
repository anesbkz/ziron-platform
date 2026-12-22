/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5: Certificate Verification Adapter
 *
 * Adapts public educational certificate verification between Supabase server-side RPC
 * (verify_certificate_public) and Firebase Cloud Function / Firestore fallback.
 */

import { db, functionsInstance } from '@/config/firebase';
import { doc, getDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { PublicCertificate } from '@/types/models';
import { PublicCertificateVerificationResult } from '@/services/certificateService';
import {
  SupabaseCommerceService,
  PublicCertificateRecord,
} from '@/services/commerce/supabaseCommerceService';
import { isSupabaseActive } from './adapterConfig';

export class CertificateAdapter {
  /**
   * Public exact verification via Supabase RPC with Firebase fallback.
   */
  public static async verifyCertificatePublic(
    identifier: string
  ): Promise<PublicCertificateVerificationResult> {
    const clean = (identifier || '').trim();
    if (!clean) {
      return {
        isValid: false,
        message: 'Please provide a valid certificate number or verification token.',
      };
    }

    if (isSupabaseActive()) {
      try {
        const records: PublicCertificateRecord[] =
          await SupabaseCommerceService.verifyCertificatePublic(clean);

        if (records && records.length > 0) {
          const rec = records[0];
          const isRevoked = rec.status.toLowerCase() === 'revoked';
          return {
            isValid: true,
            status: isRevoked ? 'REVOKED' : 'ACTIVE',
            isRevoked,
            certificateNumber: rec.certificate_number,
            recipientName: rec.student_display_name,
            courseTitle: rec.course_title,
            issuer: 'ZIRON Restart School',
            issuedAt: rec.issue_date,
            educationalDisclaimer:
              'Certificates issued by ZIRON Restart School are educational completion credentials only. They do not certify medical treatment, addiction recovery, scientific claims, or clinical outcomes.',
          };
        }
      } catch (err) {
        console.warn('Supabase verifyCertificatePublic failed, falling back to Firebase:', err);
      }
    }

    // Production Fallback: Firebase Cloud Function
    try {
      const callable = httpsCallable<
        { identifier: string },
        PublicCertificateVerificationResult
      >(functionsInstance, 'verifyCertificate');
      const res = await callable({ identifier: clean });
      return res.data;
    } catch (funcErr) {
      // Fallback direct read to publicCertificates collection in Firestore
      try {
        const pubDocRef = doc(db, 'publicCertificates', clean.toUpperCase());
        const snap = await getDoc(pubDocRef);
        if (snap.exists()) {
          const data = snap.data() as PublicCertificate;
          return {
            isValid: true,
            status: data.status,
            isRevoked: data.status === 'REVOKED',
            certificateNumber: data.certificateNumber,
            recipientName: data.recipientName,
            courseTitle: data.courseTitle,
            courseId: data.courseId,
            issuer: data.issuer,
            issuedAt: data.issuedAt,
            completedAt: data.completedAt,
            certificateType: data.certificateType,
            revokedAt: data.revokedAt,
            revocationReason: data.revocationReason,
            educationalDisclaimer:
              'Certificates issued by ZIRON Restart School are educational completion credentials only. They do not certify medical treatment, addiction recovery, scientific claims, or clinical outcomes.',
          };
        }
      } catch {
        // Ignored
      }
    }

    return {
      isValid: false,
      message: 'Certificate not found or identifier is invalid.',
    };
  }
}
