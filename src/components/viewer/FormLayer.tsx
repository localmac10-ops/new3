import type { FormField, PageRef } from '../../types/pdf';
import { displaySize, mapRect, pageRotation, pdfToDisplay } from '../../core/coordinates';
import { getFormFields } from '../../core/pdfLoader';
import { setFormValue, useDoc } from '../../store/documentStore';
import { useUi } from '../../store/uiStore';
import { useAsync } from '../hooks';
import { cx } from '../ui';

const box = 'absolute border border-blue-700/40 bg-blue-100/60 text-black focus:bg-white focus:outline-2 focus:outline-red-line';

/** Real HTML inputs over the PDF's own form fields. */
export function FormLayer({ page, scale }: { page: PageRef; scale: number }) {
  const fields = useAsync(() => getFormFields(page), [page.sourceId, page.sourceIndex]);
  const values = useDoc((s) => s.content?.formValues);
  const active = useUi((s) => s.tool === 'view' || (s.tool === 'forms' && s.formMode === 'fill'));
  if (!fields?.length || !values) return null;
  const rotation = pageRotation(page);
  const size = displaySize(page.view, rotation);
  const m = pdfToDisplay(page.view, rotation);
  return (
    <div className={cx('scheme-light absolute inset-0 z-[2]', !active && 'pointer-events-none')} data-testid="form-layer">
      {fields.map((f, i) => {
        const r = mapRect(m, f.rect);
        const key = `${page.sourceId}:${f.name}`;
        const style = {
          left: `${(r.x / size.w) * 100}%`, top: `${(r.y / size.h) * 100}%`,
          width: `${(r.w / size.w) * 100}%`, height: `${(r.h / size.h) * 100}%`,
          fontSize: Math.min(12, r.h * 0.62) * scale,
        };
        return <Input key={`${f.name}-${i}`} field={f} value={values[key] ?? f.value} set={(v) => setFormValue(key, v)} style={style} />;
      })}
    </div>
  );
}

function Input({ field: f, value, set, style }: { field: FormField; value: string; set(v: string): void; style: React.CSSProperties }) {
  const common = { 'aria-label': f.name, disabled: f.readOnly, style };
  if (f.type === 'checkbox' || f.type === 'radio') {
    const on = f.type === 'radio' ? value === f.exportValue : value !== '' && value !== 'Off';
    return (
      <input
        type={f.type}
        {...common}
        className="absolute m-0 accent-red-line"
        checked={on}
        onChange={(e) => set(e.target.checked ? f.exportValue : 'Off')}
      />
    );
  }
  if (f.type === 'dropdown') {
    return (
      <select {...common} className={cx(box, 'px-0.5')} value={value} onChange={(e) => set(e.target.value)}>
        <option value="" />
        {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  }
  const text = { value, maxLength: f.maxLen > 0 ? f.maxLen : undefined, onChange: (e: { target: { value: string } }) => set(e.target.value) };
  return f.multiline
    ? <textarea {...common} {...text} className={cx(box, 'resize-none px-1 leading-tight')} />
    : <input type="text" {...common} {...text} className={cx(box, 'px-1')} />;
}
