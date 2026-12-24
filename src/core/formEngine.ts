import type { FieldType, FormFieldOverlay, PageDescriptor, PdfRect } from '../types/pdf';
import { clampRect, pageRotation, visualSize } from './coordinates';
import { newId } from '../store/documentStore';

const FIELD_SIZE: Record<FieldType, { w: number; h: number }> = {
  text: { w: 170, h: 22 },
  checkbox: { w: 16, h: 16 },
  date: { w: 90, h: 22 },
  dropdown: { w: 150, h: 22 },
};
const LABEL: Record<FieldType, string> = { text: 'Text', checkbox: 'Checkbox', date: 'Date', dropdown: 'Dropdown' };

function nextFieldName(type: FieldType, fields: FormFieldOverlay[]): string {
  const taken = new Set(fields.map((f) => f.name));
  let i = 1;
  while (taken.has(`${LABEL[type]}${i}`)) i++;
  return `${LABEL[type]}${i}`;
}

/** Uses the drawn area, or a sensible default size when the user only tapped. */
export function makeField(page: PageDescriptor, area: PdfRect, type: FieldType, fields: FormFieldOverlay[]): FormFieldOverlay {
  const rot = pageRotation(page);
  const size = FIELD_SIZE[type];
  const [width, height] = rot % 180 === 0 ? [size.w, size.h] : [size.h, size.w];
  const tapped = area.width < 8 && area.height < 8;
  const rect = tapped
    ? { x: area.x, y: area.y - height, width, height }
    : { ...area, width: Math.max(area.width, 10), height: Math.max(area.height, 10) };
  return {
    id: newId(), pageId: page.id, rot, rect: clampRect(rect, page.view), fieldType: type, name: nextFieldName(type, fields),
    value: type === 'checkbox' ? false : '', required: false, fromExistingPdf: false,
    ...(type === 'dropdown' && { options: ['Option 1', 'Option 2'] }),
    ...(type === 'text' && { multiline: visualSize(rect, rot).h > 44 }),
  };
}
