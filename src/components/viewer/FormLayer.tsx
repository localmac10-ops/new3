import type { FormField, PageDescriptor } from '../../types/pdf';
import { displaySize, mapRect, pageRotation, pdfToDisplay } from '../../core/coordinates';
import { getFormFields } from '../../core/pdfLoader';
import { fillField, useDoc } from '../../store/documentStore';
import { existingFieldId } from '../../core/docContent';
import { isoToPdfDate, pdfDateToIso } from '../../core/dateFormat';
import { useUi } from '../../store/uiStore';
import { useAsync } from '../hooks';
import { cx } from '../ui';

const box = 'absolute border border-blue-700/40 bg-blue-100/60 text-black focus:bg-white focus:outline-2 focus:outline-red-line required:border-red-line';

/** Real HTML inputs over the PDF's own form fields. */
export function FormLayer({ page, scale }: { page: PageDescriptor; scale: number }) {
  const fields = useAsync(() => getFormFields(page), [page.sourceDocId, page.sourcePageIndex]);
  const answers = useDoc((s) => s.content?.formFields);
  const active = useUi((s) => s.tool === 'select' || (s.tool === 'form' && s.formMode === 'fill'));
  if (!fields?.length || !answers) return null;
  const rotation = pageRotation(page);
  const size = displaySize(page, rotation);
  const m = pdfToDisplay(page.view, rotation);
  return (
    // Only the fields take presses. Between them the page stays reachable, for selecting its text.
    <div className={cx('scheme-light pointer-events-none absolute inset-0 z-[2]', active && '*:pointer-events-auto')} data-testid="form-layer">
      {fields.map((f, i) => {
        const r = mapRect(m, f.rect);
        const id = existingFieldId(page.sourceDocId, f.name);
        const answer = answers.find((a) => a.id === id)?.value;
        const style = {
          left: `${(r.x / size.w) * 100}%`, top: `${(r.y / size.h) * 100}%`,
          width: `${(r.width / size.w) * 100}%`, height: `${(r.height / size.h) * 100}%`,
          fontSize: Math.min(12, r.height * 0.62) * scale,
        };
        const set = (value: string | boolean) => fillField({
          id, pageId: page.id, rot: rotation, rect: f.rect, name: f.name, value, fromExistingPdf: true, required: f.required,
          // A radio group is one choice out of several, like a list.
          fieldType: f.type === 'radio' ? 'dropdown' : f.type,
        });
        return <Input key={`${f.name}-${i}`} field={f} value={answer ?? f.value} set={set} style={style} />;
      })}
    </div>
  );
}

function Input({ field: f, value, set, style }: { field: FormField; value: string | boolean; set(v: string | boolean): void; style: React.CSSProperties }) {
  const common = { 'aria-label': f.name, disabled: f.readOnly, required: f.required, style };
  if (f.type === 'checkbox' || f.type === 'radio') {
    const on = f.type === 'radio' ? value === f.exportValue : value !== '' && value !== 'Off' && value !== false;
    return (
      <input
        type={f.type}
        {...common}
        className="absolute m-0 accent-red-line"
        checked={on}
        onChange={(e) => set(f.type === 'radio' ? f.exportValue : e.target.checked)}
      />
    );
  }
  const written = String(value);
  if (f.type === 'dropdown') {
    return (
      <select {...common} className={cx(box, 'px-0.5')} value={written} onChange={(e) => set(e.target.value)}>
        <option value="" />
        {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  }
  const { dateFormat } = f;
  const iso = dateFormat && written ? pdfDateToIso(written, dateFormat) : '';
  // A date the PDF wrote some other way stays readable as text.
  if (dateFormat && iso !== null) {
    return <input type="date" {...common} className={cx(box, 'px-1')} value={iso} onChange={(e) => set(isoToPdfDate(e.target.value, dateFormat))} />;
  }
  const text = { value: written, maxLength: f.maxLen > 0 ? f.maxLen : undefined, onChange: (e: { target: { value: string } }) => set(e.target.value) };
  return f.multiline
    ? <textarea {...common} {...text} className={cx(box, 'resize-none px-1 leading-tight')} />
    : <input type="text" {...common} {...text} className={cx(box, 'px-1')} />;
}
