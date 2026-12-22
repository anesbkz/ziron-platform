/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5: Restart Fund Statistics Adapter
 *
 * Adapts public Restart Fund aggregate statistics queries between Supabase server-side RPC
 * (get_restart_fund_stats) and fallback defaults.
 */

import {
  SupabaseCommerceService,
  RestartFundStats,
} from '@/services/commerce/supabaseCommerceService';
import { isSupabaseActive } from './adapterConfig';

export interface PublicRestartFundStats {
  totalContributedDzd: number;
  deliveredOrdersCount: number;
}

export class RestartFundAdapter {
  /**
   * Retrieves public aggregate Restart Fund statistics via Supabase RPC with fallback.
   */
  public static async getRestartFundStats(): Promise<PublicRestartFundStats> {
    if (isSupabaseActive()) {
      try {
        const stats: RestartFundStats = await SupabaseCommerceService.getRestartFundStats();
        return {
          totalContributedDzd: stats.total_contributed_dzd,
          deliveredOrdersCount: stats.delivered_orders_count,
        };
      } catch (err) {
        console.warn('Supabase getRestartFundStats failed, falling back to defaults:', err);
      }
    }

    // Default fallback
    return {
      totalContributedDzd: 0,
      deliveredOrdersCount: 0,
    };
  }
}
