import type { FieldObject, FieldType, PageRef, PdfObject, Rect } from '../types/pdf';
import { clampRect, pageRotation } from '../core/coordinates';
import { newId } from '../store/documentStore';

export const FIELD_SIZE: Record<FieldType, { w: number; h: number }> = {
  text: { w: 170, h: 22 },
  checkbox: { w: 16, h: 16 },
  dropdown: { w: 150, h: 22 },
};
const LABEL: Record<FieldType, string> = { text: 'Text', checkbox: 'Checkbox', dropdown: 'Dropdown' };

export function nextFieldName(type: FieldType, objects: PdfObject[]): string {
  const taken = new Set(objects.flatMap((o) => (o.kind === 'field' ? [o.name] : [])));
  let i = 1;
  while (taken.has(`${LABEL[type]}${i}`)) i++;
  return `${LABEL[type]}${i}`;
}

/** Uses the drawn area, or a sensible default size when the user only tapped. */
export function makeField(page: PageRef, area: Rect, type: FieldType, objects: PdfObject[]): FieldObject {
  const rot = pageRotation(page);
  const size = FIELD_SIZE[type];
  const [dw, dh] = rot % 180 === 0 ? [size.w, size.h] : [size.h, size.w];
  const tapped = area.w < 8 && area.h < 8;
  const rect = tapped
    ? { x: area.x, y: area.y - dh, w: dw, h: dh }
    : { ...area, w: Math.max(area.w, 10), h: Math.max(area.h, 10) };
  const visualHeight = rot % 180 === 0 ? rect.h : rect.w;
  return {
    id: newId(), pageId: page.id, kind: 'field', rot, rect: clampRect(rect, page.view), fieldType: type,
    name: nextFieldName(type, objects), options: type === 'dropdown' ? ['Option 1', 'Option 2'] : [],
    multiline: type === 'text' && visualHeight > 44, value: '',
  };
}
