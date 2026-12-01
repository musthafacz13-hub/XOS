import React from 'react';
import { CreditCard } from 'lucide-react';
import { AdminDashboardPayload } from '../adminTypes';
import {
  AdminEmptyState,
  AdminLoadingState,
  AdminUnavailableNotice
} from '../components/AdminPrimitives';

interface PlansScreenProps {
  data: AdminDashboardPayload | null;
  loading: boolean;
}

export const PlansScreen: React.FC<PlansScreenProps> = ({ data, loading }) => {
  if (loading && !data) {
    return <AdminLoadingState label="Checking Supabase subscription tables..." />;
  }

  return (
    <div className="space-y-5">
      <AdminUnavailableNotice
        title="Subscription & billing metrics unavailable"
        description="No subscriptions, plans, or billing tables exist in the current Supabase schema. Real subscription revenue and tier counts are not fabricated."
      />

      <AdminEmptyState
        icon={<CreditCard className="w-5 h-5" />}
        title="No Subscription Data Configured"
        description="OVELIS currently operates without a billing or subscription table in Supabase. Once a verified billing schema is added, real subscriber counts and plan metrics will appear here."
      />
    </div>
  );
};
