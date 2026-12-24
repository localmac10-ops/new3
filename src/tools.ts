import {
  Camera, EyeOff, Files, Hand, Highlighter, Minimize2, PenLine, ScanText, Stamp, TextCursorInput, Type, type LucideIcon,
} from 'lucide-react';
import type { ToolId } from './store/uiStore';

export interface ToolInfo {
  id: ToolId;
  label: string;
  icon: LucideIcon;
  blurb: string;
}

export const TOOLS: ToolInfo[] = [
  { id: 'view', label: 'Read', icon: Hand, blurb: 'Scroll, zoom and fill in forms' },
  { id: 'organize', label: 'Pages', icon: Files, blurb: 'Merge, split, reorder, rotate' },
  { id: 'text', label: 'Edit text', icon: Type, blurb: 'Rewrite a line or add new text' },
  { id: 'annotate', label: 'Mark up', icon: Highlighter, blurb: 'Highlight, draw, leave notes' },
  { id: 'sign', label: 'Sign', icon: PenLine, blurb: 'Draw or photograph a signature' },
  { id: 'forms', label: 'Forms', icon: TextCursorInput, blurb: 'Fill fields or create new ones' },
  { id: 'redact', label: 'Redact', icon: EyeOff, blurb: 'Remove text for good, then verify' },
  { id: 'ocr', label: 'OCR', icon: ScanText, blurb: 'Make scans searchable, Hindi and English' },
  { id: 'compress', label: 'Compress', icon: Minimize2, blurb: 'Shrink to fit an upload limit' },
  { id: 'stamp', label: 'Stamp', icon: Stamp, blurb: 'Watermarks and page numbers' },
  { id: 'scan', label: 'Scan', icon: Camera, blurb: 'Camera or photos to PDF' },
];

/** The phone dock: six slots, the first tool of each opens by default. Scanning starts from Pages. */
export const DOCK: { label: string; tools: ToolId[] }[] = [
  { label: 'Pages', tools: ['organize', 'stamp'] },
  { label: 'Edit', tools: ['text', 'annotate'] },
  { label: 'Sign', tools: ['sign', 'forms'] },
  { label: 'Redact', tools: ['redact'] },
  { label: 'OCR', tools: ['ocr'] },
  { label: 'Compress', tools: ['compress'] },
];

export const toolInfo = (id: ToolId) => TOOLS.find((t) => t.id === id) as ToolInfo;
