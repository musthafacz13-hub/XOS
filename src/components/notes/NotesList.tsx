import React from 'react';
import { CurrencyCode } from '../../types';
import { Note } from '../../types/notes';
import { NoteCard } from './NoteCard';

interface NotesListProps {
  notes: Note[];
  currency?: CurrencyCode;
  selectedNoteId: string | null;
  onSelectNote: (note: Note) => void;
}

export const NotesList: React.FC<NotesListProps> = React.memo(({
  notes,
  currency = 'INR',
  selectedNoteId,
  onSelectNote
}) => {
  return (
    <div className="space-y-2.5" role="list" aria-label="Saved notes">
      {notes.map((note) => (
        <div key={note.id} role="listitem">
          <NoteCard
            note={note}
            currency={currency}
            isSelected={note.id === selectedNoteId}
            onSelect={onSelectNote}
          />
        </div>
      ))}
    </div>
  );
});
