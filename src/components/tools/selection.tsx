import { Trash2 } from 'lucide-react';
import type { DocContent, Layer } from '../../types/pdf';
import { removeItems, useDoc } from '../../store/documentStore';
import { uiStore, useUi } from '../../store/uiStore';
import { Button } from '../ui';

/** The item being edited on the page, if it lives in this list. */
export function useSelected<L extends Layer>(layer: L): DocContent[L][number] | null {
  const id = useUi((s) => s.selectedId);
  return useDoc((s) => s.content?.[layer].find((x) => x.id === id) ?? null);
}

export const DeleteSelected = ({ id }: { id: string }) => (
  <Button icon={Trash2} wide onClick={() => {
    uiStore.set({ selectedId: null });
    removeItems('Delete', [id]);
  }}>Delete</Button>
);
