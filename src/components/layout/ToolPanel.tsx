import { lazy, Suspense } from 'react';
import type { ToolId } from '../../store/uiStore';
import { FormsPanel, SignPanel } from '../tools/FormSignaturePanel';
import { OrganizerPanel, StampPanel } from '../tools/OrganizerPanel';
import { AnnotatePanel, TextPanel } from '../tools/TextEditPanel';
import { Hint } from '../ui';

const RedactPanel = lazy(() => import('../tools/RedactPanel'));
const OcrPanel = lazy(() => import('../tools/OcrPanel'));
const CompressPanel = lazy(() => import('../tools/CompressPanel'));

export function ToolPanel({ tool }: { tool: ToolId }) {
  return <Suspense fallback={<Hint>Loading…</Hint>}><div className="space-y-5 pt-1">{panel(tool)}</div></Suspense>;
}

function panel(tool: ToolId) {
  switch (tool) {
    case 'view': return <Hint>Pick a tool to change this document. Form fields on the page can be filled in right away.</Hint>;
    case 'organize': return <OrganizerPanel />;
    case 'text': return <TextPanel />;
    case 'annotate': return <AnnotatePanel />;
    case 'sign': return <SignPanel />;
    case 'forms': return <FormsPanel />;
    case 'stamp': return <StampPanel />;
    case 'redact': return <RedactPanel />;
    case 'ocr': return <OcrPanel />;
    case 'compress': return <CompressPanel />;
    case 'scan': return null; // opens as its own window, see setTool
  }
}
