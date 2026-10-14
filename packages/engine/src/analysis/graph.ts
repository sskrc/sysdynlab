/** Small graph utilities on integer node ids 0..n-1 with adjacency lists. */

/** Tarjan's strongly connected components. Returns components in reverse topological order. */
export function stronglyConnected(n: number, adj: (number[] | Set<number>)[]): number[][] {
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const stack: number[] = [];
  const out: number[][] = [];
  let counter = 0;

  // iterative DFS to avoid stack overflows on large models
  for (let root = 0; root < n; root++) {
    if (index[root] !== -1) continue;
    const work: { v: number; it: Iterator<number> }[] = [];
    const push = (v: number) => {
      index[v] = low[v] = counter++;
      stack.push(v);
      onStack[v] = 1;
      work.push({ v, it: (adj[v] as Iterable<number>)[Symbol.iterator]() });
    };
    push(root);
    while (work.length) {
      const top = work[work.length - 1];
      const nx = top.it.next();
      if (!nx.done) {
        const w = nx.value;
        if (index[w] === -1) {
          push(w);
        } else if (onStack[w]) {
          low[top.v] = Math.min(low[top.v], index[w]);
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].v;
        low[parent] = Math.min(low[parent], low[top.v]);
      }
      if (low[top.v] === index[top.v]) {
        const comp: number[] = [];
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = 0;
          comp.push(w);
        } while (w !== top.v);
        out.push(comp);
      }
    }
  }
  return out;
}

/**
 * Topological order of nodes where `deps[v]` lists the nodes v depends on
 * (they come first). Returns `{ order, cycles }`; cycles are SCCs of size > 1
 * or self-dependencies.
 */
export function topoSort(n: number, deps: (number[] | Set<number>)[]): { order: number[]; cycles: number[][] } {
  const sccs = stronglyConnected(n, deps);
  // Tarjan on the dependency graph emits components in reverse topological order
  // of the "depends on" relation, i.e. dependencies first.
  const order: number[] = [];
  const cycles: number[][] = [];
  for (const comp of sccs) {
    if (comp.length > 1) {
      cycles.push(comp);
      continue;
    }
    const v = comp[0];
    let self = false;
    for (const d of deps[v]) if (d === v) self = true;
    if (self) cycles.push(comp);
    else order.push(v);
  }
  return { order, cycles };
}
