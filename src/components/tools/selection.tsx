import { Trash2 } from 'lucide-react';
import { removeObjects, useDoc } from '../../store/documentStore';
import { uiStore, useUi } from '../../store/uiStore';
import { Button } from '../ui';

/** The object being edited on the page, if it is of this kind. */
export function useSelected<K extends string>(kind: K) {
  const id = useUi((s) => s.selectedId);
  const o = useDoc((s) => s.content?.objects.find((x) => x.id === id));
  return o && o.kind === kind ? o : null;
}

export const DeleteSelected = ({ id }: { id: string }) => (
  <Button icon={Trash2} wide onClick={() => {
    uiStore.set({ selectedId: null });
    removeObjects('Delete', [id]);
  }}>Delete</Button>
);
