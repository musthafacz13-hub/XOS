import React from 'react';
import { FileText } from 'lucide-react';
import { EmptyState } from '../common/EmptyState';

interface NotesEmptyStateProps {
  onCreateNote: () => void;
  disabled?: boolean;
}

export const NotesEmptyState: React.FC<NotesEmptyStateProps> = ({
  onCreateNote,
  disabled = false
}) => {
  return (
    <EmptyState
      icon={FileText}
      iconName="notes"
      title="No notes yet"
      description={
        disabled
          ? 'You are currently offline. You can view only.'
          : 'Create a clean note and save it securely to your account.'
      }
      actionLabel="New Note"
      onAction={onCreateNote}
      actionDisabled={disabled}
      actionTitle={disabled ? 'You are currently offline. You can view only.' : undefined}
    />
  );
};
