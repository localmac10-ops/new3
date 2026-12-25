import { useState } from 'react';
import { FolderOpen, LogOut } from 'lucide-react';
import { docStore } from '../store/documentStore';
import { closeAndForget } from '../store/session';
import { Button, Modal } from './ui';

export function DocumentActions({ onOpen }: { onOpen(): void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button icon={FolderOpen} onClick={onOpen}>Open file</Button>
      <Button icon={LogOut} onClick={() => (docStore.get().dirty ? setAsking(true) : void closeAndForget())}>Close</Button>
      {asking && (
        <Modal title="Close without saving?" onClose={() => setAsking(false)} footer={
          <>
            <Button className="flex-1" onClick={() => setAsking(false)}>Keep editing</Button>
            <Button tone="primary" className="flex-1" onClick={() => void closeAndForget()}>Discard and close</Button>
          </>
        }>
          <p className="text-sm leading-relaxed text-fog-300">Your edits have not been saved as a PDF yet. Closing deletes them from this device.</p>
        </Modal>
      )}
    </div>
  );
}
