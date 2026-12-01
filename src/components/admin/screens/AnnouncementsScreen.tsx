import React from 'react';
import { Megaphone } from 'lucide-react';
import { AdminDashboardPayload } from '../adminTypes';
import {
  AdminEmptyState,
  AdminLoadingState,
  AdminUnavailableNotice
} from '../components/AdminPrimitives';

interface AnnouncementsScreenProps {
  data: AdminDashboardPayload | null;
  loading: boolean;
}

export const AnnouncementsScreen: React.FC<AnnouncementsScreenProps> = ({ data, loading }) => {
  if (loading && !data) {
    return <AdminLoadingState label="Checking Supabase announcements schema..." />;
  }

  return (
    <div className="space-y-5">
      <AdminUnavailableNotice
        title="Announcements table not configured"
        description="No public.announcements table exists in the current Supabase schema. Simulated draft and published preview announcements have been removed."
      />

      <AdminEmptyState
        icon={<Megaphone className="w-5 h-5" />}
        title="No Live Announcements Table"
        description="Add a Supabase announcements table and server-side admin write endpoint if you want to publish persistent in-app announcements to OVELIS users."
      />
    </div>
  );
};
