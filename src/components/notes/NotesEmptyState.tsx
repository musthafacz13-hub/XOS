import React from 'react';
import { StickyNote } from 'lucide-react';
import { EmptyState } from '../common/EmptyState';

interface NotesEmptyStateProps {
  onCreateNote: () => void;
}

export const NotesEmptyState: React.FC<NotesEmptyStateProps> = ({ onCreateNote }) => {
  return (
    <EmptyState
      icon={StickyNote}
      iconName="notes"
      title="No financial plans or notes yet"
      description="Plan upcoming bills, monthly budgets, future purchases, and personal reminders. Convert any item into an expense whenever you are ready."
      actionLabel="Create First Plan"
      onAction={onCreateNote}
    />
  );
};
