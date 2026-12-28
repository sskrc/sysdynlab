import { canonicalName, type Model, type SketchElement } from '@sysdynlab/model';

const r = (n: number) => Math.round(n);

/** Id-free, order-independent representation used to compare models structurally. */
export function normalizeModel(m: Model) {
  const vname = (id: string) => (m.variables[id] ? canonicalName(m.variables[id].name) : `?${id}`);
  const elKey = (e: SketchElement | undefined): string => {
    if (!e) return 'missing';
    switch (e.type) {
      case 'stock':
      case 'aux':
      case 'alias':
      case 'flow':
        return `${e.type}:${vname(e.varId)}`;
      case 'cloud':
        return `cloud@${r(e.x)},${r(e.y)}`;
      case 'comment':
        return `comment:${e.text.replace(/\s+/g, ' ').trim()}`;
      case 'graph':
        return `graph:${e.series.join(',')}`;
    }
  };
  const variables = Object.values(m.variables)
    .map((v) => ({
      name: canonicalName(v.name),
      kind: v.kind,
      equation: v.equation,
      initial: v.initial || undefined,
      lookup: v.lookup,
      subscripts: v.subscripts?.length ? v.subscripts : undefined,
      elementEquations: v.elementEquations?.map((e) => ({ ...e, initial: e.initial || undefined })),
      units: v.units,
      range: v.range,
      doc: v.doc,
      group: v.group,
      supplementary: v.supplementary || undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const dimensions = Object.values(m.dimensions)
    .map((d) => ({ name: d.name, elements: d.elements, mappings: d.mappings, equivalentTo: d.equivalentTo }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const views = Object.values(m.views)
    .sort((a, b) => a.order - b.order)
    .map((view) => {
      const els = Object.values(m.elements).filter((e) => e.view === view.id);
      const elements = els
        .map((e) => {
          const base = `${elKey(e)}@${r(e.x)},${r(e.y)}`;
          if (e.type === 'flow') return `${base} ${elKey(m.elements[e.from])}->${elKey(m.elements[e.to])}`;
          return base;
        })
        .sort();
      const connectors = Object.values(m.connectors)
        .filter((c) => c.view === view.id)
        .map(
          (c) =>
            `${elKey(m.elements[c.from])}->${elKey(m.elements[c.to])} ${c.polarity ?? ''}${c.curve ? ` curve(${r(c.curve.x)},${r(c.curve.y)})` : ''}${c.delay ? ' delay' : ''}`,
        )
        .sort();
      return { name: view.name, elements, connectors };
    });
  return { settings: m.settings, variables, dimensions, views, graphs: Object.values(m.graphs).length };
}
