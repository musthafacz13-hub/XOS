import React from 'react';
import { LifeBuoy } from 'lucide-react';
import { AdminDashboardPayload } from '../adminTypes';
import {
  AdminEmptyState,
  AdminLoadingState,
  AdminUnavailableNotice
} from '../components/AdminPrimitives';

interface SupportScreenProps {
  data: AdminDashboardPayload | null;
  loading: boolean;
}

export const SupportScreen: React.FC<SupportScreenProps> = ({ data, loading }) => {
  if (loading && !data) {
    return <AdminLoadingState label="Checking Supabase support ticket schema..." />;
  }

  return (
    <div className="space-y-5">
      <AdminUnavailableNotice
        title="Support ticket table not configured"
        description="No public.support_tickets table exists in the current Supabase schema. Simulated user tickets and replies have been removed."
      />

      <AdminEmptyState
        icon={<LifeBuoy className="w-5 h-5" />}
        title="No Live Support Queue"
        description="Connect a persistent Supabase support ticket schema when you are ready to manage customer tickets from the Admin Console."
      />
    </div>
  );
};
