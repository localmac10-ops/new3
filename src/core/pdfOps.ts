import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFPageLeaf, PDFPageTree, PDFRef,
  PDFStream, PDFString, type PDFContext, type PDFObject, type PDFRawStream,
} from 'pdf-lib';

export const N = (s: string) => PDFName.of(s);

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false });
}

export async function savePdf(doc: PDFDocument): Promise<Uint8Array<ArrayBuffer>> {
  await doc.flush();
  collectGarbage(doc.context);
  const bytes = await doc.save({ useObjectStreams: true, updateFieldAppearances: false, addDefaultPage: false });
  return bytes as Uint8Array<ArrayBuffer>;
}

function visitRefs(obj: PDFObject | undefined, onRef: (r: PDFRef) => void): void {
  if (obj instanceof PDFRef) onRef(obj);
  else if (obj instanceof PDFStream) visitRefs(obj.dict, onRef);
  else if (obj instanceof PDFDict) for (const v of obj.values()) visitRefs(v, onRef);
  else if (obj instanceof PDFArray) for (let i = 0; i < obj.size(); i++) visitRefs(obj.get(i), onRef);
}

/** pdf-lib writes every object it ever parsed. This drops the ones nothing points to. */
export function collectGarbage(context: PDFContext): number {
  const seen = new Set<PDFRef>();
  const queue: PDFRef[] = [];
  const push = (r: PDFRef) => {
    if (!seen.has(r)) {
      seen.add(r);
      queue.push(r);
    }
  };
  visitRefs(context.trailerInfo.Root, push);
  visitRefs(context.trailerInfo.Info, push);
  while (queue.length) visitRefs(context.lookup(queue.pop() as PDFRef), push);
  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(ref)) {
      context.delete(ref);
      removed++;
    }
  }
  return removed;
}

/* ---------- Pictures and fonts shared between pages ---------- */

/** Drawing instructions stored in a way that cannot be unpacked here. */
export class UnreadableDrawing extends Error {}

/** The dictionaries of a resource dictionary, one per kind: /XObject, /Font, /Pattern and so on. */
export function resourceKinds(context: PDFContext, resources: PDFDict | undefined): PDFDict[] {
  return (resources?.values() ?? []).map((v) => context.lookup(v)).filter((v): v is PDFDict => v instanceof PDFDict);
}

/** Adds every name that the drawing instructions in `stream` mention. More than it uses is fine, fewer is not. */
function namesIn(context: PDFContext, stream: PDFObject | undefined, into: Set<string>): void {
  const s = context.lookup(stream);
  if (s instanceof PDFArray) return s.asArray().forEach((part) => namesIn(context, part, into));
  if (!s) return;
  let code: string;
  try {
    code = new TextDecoder('latin1').decode(decodePDFRawStream(s as PDFRawStream).decode());
  } catch {
    throw new UnreadableDrawing();
  }
  for (const m of code.matchAll(/\/([^\s/[\]<>(){}%]*)/g)) into.add(PDFName.of(m[1]).decodeText());
}

/**
 * Some programs (FPDF, TCPDF) write one resource dictionary for the whole file: every page then points at the
 * pictures of every other page. The pictures and fonts of a page that is taken out would stay in the file through
 * its neighbours. This takes out of the dictionaries in `kinds` whatever no remaining page or drawing mentions.
 * `stays` says which pages still draw with them. Throws UnreadableDrawing, with nothing changed, if it cannot tell.
 */
export function dropUnusedResources(doc: PDFDocument, kinds: Set<PDFDict>, stays: (pageIndex: number) => boolean = () => true): void {
  const { catalog, context } = doc;
  collectGarbage(context);
  // Form fields name their fonts in a string, where the search below cannot see them.
  for (const kind of resourceKinds(context, catalog.lookupMaybe(N('AcroForm'), PDFDict)?.lookupMaybe(N('DR'), PDFDict))) kinds.delete(kind);
  const users: { resources: PDFDict | undefined; code: PDFObject[] }[] = [];
  doc.getPages().forEach((page, i) => {
    if (stays(i)) users.push({ resources: page.node.Resources(), code: [page.node.get(N('Contents'))].filter((c) => !!c) as PDFObject[] });
  });
  for (const [, o] of context.enumerateIndirectObjects()) {
    if (o instanceof PDFStream && (o.dict.get(N('Subtype')) === N('Form') || o.dict.has(N('Resources')))) {
      users.push({ resources: o.dict.lookupMaybe(N('Resources'), PDFDict), code: [o] });
    } else if (o instanceof PDFDict && o.get(N('Subtype')) === N('Type3')) {
      users.push({ resources: o.lookupMaybe(N('Resources'), PDFDict), code: o.lookupMaybe(N('CharProcs'), PDFDict)?.values() ?? [] });
    }
  }
  const used = new Map([...kinds].map((kind) => [kind, new Set<string>()]));
  // A drawing without resources of its own borrows those of whichever page shows it.
  const anywhere = new Set<string>();
  for (const user of users) {
    const own = resourceKinds(context, user.resources).filter((kind) => kinds.has(kind));
    if (user.resources && !own.length) continue;
    const names = user.resources ? new Set<string>() : anywhere;
    for (const code of user.code) namesIn(context, code, names);
    for (const kind of own) for (const name of names) used.get(kind)?.add(name);
  }
  for (const [kind, names] of used) {
    for (const key of kind.keys()) {
      const name = key.decodeText();
      // /DefaultRGB and its kin apply without being mentioned.
      if (!names.has(name) && !anywhere.has(name) && !name.startsWith('Default')) kind.delete(key);
    }
  }
}

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

/**
 * Makes `leaves` the only pages of the document, in that order. Pages left out are deleted for real,
 * with their annotations, form fields and accessibility text, not just unlinked.
 */
export function setPageOrder(doc: PDFDocument, leaves: PDFRef[], hasRemovedPages: boolean): void {
  const { context, catalog } = doc;
  const nodes = leaves.map((ref) => context.lookup(ref) as PDFPageLeaf);
  // Pictures that a page leaving the file shares with one that stays, or that a page brought in from another
  // file shares with pages left behind there, must not come along. Collected now, while every page can be read.
  const before = new Map(doc.getPages().map((p) => [p.ref, p.node]));
  const maybeShared = new Set<PDFDict>();
  for (const [ref, node] of before) if (!leaves.includes(ref)) for (const kind of resourceKinds(context, node.Resources())) maybeShared.add(kind);
  leaves.forEach((ref, i) => {
    if (!before.has(ref)) for (const kind of resourceKinds(context, nodes[i].Resources())) maybeShared.add(kind);
  });
  for (const node of nodes) {
    for (const key of INHERITED) {
      const value = node.getInheritableAttribute(N(key));
      if (value && !node.has(N(key))) node.set(N(key), value);
    }
  }
  const tree = PDFPageTree.withContext(context);
  const treeRef = context.register(tree);
  leaves.forEach((ref, i) => {
    nodes[i].setParent(treeRef);
    tree.pushLeafNode(ref);
  });
  catalog.set(N('Pages'), treeRef);

  const kept = new Set(leaves);
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    const isPage = obj instanceof PDFPageLeaf || (obj instanceof PDFDict && obj.get(N('Type')) === N('Page'));
    if (isPage && !kept.has(ref)) context.delete(ref);
  }
  leaves.forEach((ref, i) => forEachAnnot(nodes[i], (annot) => annot.set(N('P'), ref)));
  if (hasRemovedPages) {
    // The structure tree can hold the text of removed pages (ActualText, Alt).
    catalog.delete(N('StructTreeRoot'));
    catalog.delete(N('MarkInfo'));
  }
  // pdf-lib caches the page list.
  (doc as unknown as { pageCache: { invalidate(): void } }).pageCache.invalidate();
  if (maybeShared.size) {
    try {
      dropUnusedResources(doc, maybeShared);
    } catch (err) {
      // A neighbour's drawing cannot be read, so nobody can tell which pictures it needs. The pages are still out;
      // their pictures stay in the file rather than risk a page that stayed.
      if (!(err instanceof UnreadableDrawing)) throw err;
      console.warn('Shared pictures of removed pages were kept: a page that uses the same list cannot be read.');
    }
  }
}

export function forEachAnnot(page: PDFPageLeaf, fn: (annot: PDFDict, ref: PDFRef | null, index: number) => void): void {
  const annots = page.Annots();
  if (!annots) return;
  for (let i = 0; i < annots.size(); i++) {
    const raw = annots.get(i);
    const annot = page.context.lookup(raw);
    if (annot instanceof PDFDict) fn(annot, raw instanceof PDFRef ? raw : null, i);
  }
}

function fieldName(dict: PDFDict): string {
  const t = dict.lookup(N('T'));
  return t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : '';
}

/**
 * Makes the AcroForm match the widgets that are really on pages: drops fields of removed pages,
 * registers fields that came in with merged pages and renames clashes.
 */
export function reconcileForm(doc: PDFDocument): void {
  const { context, catalog } = doc;
  const onPage = new Set<PDFRef>();
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    forEachAnnot(page.node, (annot, ref, i) => {
      if (annot.get(N('Subtype')) !== N('Widget')) return;
      if (!ref) {
        ref = context.register(annot);
        annots?.set(i, ref);
      }
      onPage.add(ref);
    });
  }
  const hadForm = catalog.has(N('AcroForm'));
  if (onPage.size === 0) {
    catalog.delete(N('AcroForm'));
    return;
  }

  const roots = new Set<PDFRef>();
  for (const widget of onPage) {
    let ref = widget;
    const chain = new Set<PDFRef>([ref]);
    for (;;) {
      const parent = context.lookupMaybe(ref, PDFDict)?.get(N('Parent'));
      if (!(parent instanceof PDFRef) || chain.has(parent) || !context.lookup(parent)) break;
      chain.add(parent);
      ref = parent;
    }
    roots.add(ref);
  }
  const prune = (ref: PDFRef, depth: number): boolean => {
    const dict = context.lookupMaybe(ref, PDFDict);
    if (!dict || depth > 20) return false;
    const kids = dict.lookupMaybe(N('Kids'), PDFArray);
    if (!kids) return onPage.has(ref);
    const alive = kids.asArray().filter((k): k is PDFRef => k instanceof PDFRef && prune(k, depth + 1));
    dict.set(N('Kids'), context.obj(alive));
    return alive.length > 0;
  };

  const acro = hadForm ? catalog.lookup(N('AcroForm')) : undefined;
  const form = acro instanceof PDFDict ? acro : (context.obj({ DA: PDFString.of('/Helv 0 Tf 0 g') }) as PDFDict);
  if (!(acro instanceof PDFDict)) catalog.set(N('AcroForm'), context.register(form));
  const oldFields = form.lookupMaybe(N('Fields'), PDFArray)?.asArray() ?? [];
  const ordered = [...oldFields.filter((f): f is PDFRef => f instanceof PDFRef && roots.has(f)), ...roots];
  const fields = [...new Set(ordered)].filter((r) => prune(r, 0));
  const names = new Set<string>();
  for (const ref of fields) {
    const dict = context.lookup(ref, PDFDict);
    const name = fieldName(dict);
    if (!name) continue;
    let unique = name;
    for (let i = 2; names.has(unique); i++) unique = `${name}_${i}`;
    if (unique !== name) dict.set(N('T'), PDFHexString.fromText(unique));
    names.add(unique);
  }
  form.set(N('Fields'), context.obj(fields));
  form.delete(N('XFA'));
}

/** Removes document information, XMP and producer data. */
export function stripMetadata(doc: PDFDocument): void {
  const { context, catalog } = doc;
  context.trailerInfo.Info = undefined;
  context.trailerInfo.ID = undefined;
  catalog.delete(N('Metadata'));
  catalog.delete(N('PieceInfo'));
  for (const [, obj] of context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFStream ? obj.dict : obj;
    if (!(dict instanceof PDFDict)) continue;
    dict.delete(N('PieceInfo'));
    dict.delete(N('LastModified'));
    if (dict.lookup(N('Metadata')) instanceof PDFStream) dict.delete(N('Metadata'));
  }
}

export function numberAt(arr: PDFArray, i: number): number {
  return arr.lookup(i, PDFNumber).asNumber();
}
