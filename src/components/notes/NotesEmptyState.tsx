import React from 'react';
import { FileText } from 'lucide-react';
import { EmptyState } from '../common/EmptyState';

interface NotesEmptyStateProps {
  onCreateNote: () => void;
}

export const NotesEmptyState: React.FC<NotesEmptyStateProps> = ({ onCreateNote }) => {
  return (
    <EmptyState
      icon={FileText}
      iconName="notes"
      title="No notes yet"
      description="Create a clean note and save it securely to your account."
      actionLabel="New Note"
      onAction={onCreateNote}
    />
  );
};
