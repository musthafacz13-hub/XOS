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
      title="No memos or documents yet"
      description="Write clean memos and formatted A4 documents with headings, lists, automatic saving, printing, and PDF export."
      actionLabel="Create First Memo"
      onAction={onCreateNote}
    />
  );
};
