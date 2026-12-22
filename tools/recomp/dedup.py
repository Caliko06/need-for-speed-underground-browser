"""Mid-function entry deduplication (RN_DEDUP=1), planned over the whole program by FlagABI and applied by Lifter.lift.

A seed inside another function (a switch case, a shared tail) used to be lifted as a full copy of everything it reaches.
When function B's instructions, with the same edges, are a subset of function A's, both share one C body with several
entries: `f_A_x(c, entry)`; f_A and f_B stay `void f(Ctx *)` and only call it.

  main group  A plus the entries that do not sit inside a loop of A (or are that loop's header): A's loops stay reducible.
  pool        the entries in the middle of a loop of A. An edge into a loop makes clang add a dispatch to every iteration,
              so A keeps its own body and these entries share one second copy.
RN_DEDUP=2 puts those entries in the main group too (smallest, but it slows A's loops).

Soundness: signature() is equality of address, size, edges, targets and jump table per instruction, so the shared body
decodes the same x86 from every entry. The lifter closes its esp check runs at each entry (a check made before the entry
would otherwise be skipped), and returns the union of the flags any member's callers read.
"""
from __future__ import annotations

from collections import defaultdict
import os

LEVEL = int(os.environ.get("RN_DEDUP") or 0) if os.environ.get("RN_COV") != "1" else 0
MIN_INSNS = 12              # a smaller body is about the size of its wrapper and dispatch case
MODULES = 0xa0000000        # ABK modules (abk.CB0): lifted by another Lifter, left alone


class Graph(dict):
    """The compact flag graph, plus what the plan needs from the full body (survives the pool's pickle)."""
    sig = succ = None


def annotate(compact, graph, body, switches):
    g = Graph(compact)
    g.sig, g.succ = {}, {}
    for a, (_, _, succ, edge, target) in graph.items():
        computed = edge == "tail" and target is None     # its succ is every case label of the function: compare the table
        g.sig[a] = (body[a].size, None if computed else succ, edge, target, tuple(sorted(switches.get(a, ()))))
        g.succ[a] = succ
    return g


def loops(succ):
    """Outermost loops: address -> (loop id, is an entry of the loop). Iterative Tarjan."""
    index, low, on, stack, out, n = {}, {}, set(), [], {}, 0
    comp = {}
    for root in succ:
        if root in index:
            continue
        work = [(root, iter(succ[root]))]
        index[root] = low[root] = n; n += 1
        stack.append(root); on.add(root)
        while work:
            v, it = work[-1]
            for w in it:
                if w not in succ:
                    continue
                if w not in index:
                    index[w] = low[w] = n; n += 1
                    stack.append(w); on.add(w)
                    work.append((w, iter(succ[w])))
                    break
                if w in on:
                    low[v] = min(low[v], index[w])
            else:
                work.pop()
                if work:
                    low[work[-1][0]] = min(low[work[-1][0]], low[v])
                if low[v] == index[v]:
                    scc = []
                    while True:
                        w = stack.pop(); on.discard(w); scc.append(w)
                        if w == v:
                            break
                    if len(scc) > 1 or v in succ[v]:
                        for w in scc:
                            comp[w] = v
    heads = {w for v, ss in succ.items() for w in ss if w in comp and comp.get(v) != comp[w]}
    return comp, heads


def plan(graphs, native=()):
    """{leader: (entries...)} and {member: leader}."""
    sigs = {e: g.sig for e, g in graphs.items() if e < MODULES and e not in native and getattr(g, "sig", None)}
    holders = defaultdict(list)
    for a, s in sigs.items():
        for x in s:
            if x in sigs and x != a:
                holders[x].append(a)
    rank = lambda e: (len(sigs[e]), -e)
    children = defaultdict(list)
    for b, sb in sigs.items():
        if len(sb) < MIN_INSNS:
            continue
        for a in sorted(holders[b], key=rank, reverse=True):
            if rank(a) <= rank(b):
                break
            if sb.items() <= sigs[a].items():
                children[a].append(b)
                break
    groups = {}
    for a, kids in children.items():
        comp, heads = loops(graphs[a].succ)
        inner = [] if LEVEL >= 2 else [b for b in sorted(kids) if b in comp and (b not in heads or a in comp and comp[a] == comp[b])]
        main = [b for b in sorted(kids) if b not in inner]
        if main:
            groups[a] = (a, *main)
        # The pool leader's first instruction gets synthetic edges to the other entries (diet_nodes): it must be a plain one.
        lead = next((b for b in inner if sigs[b][b][2] is None), None)
        if len(inner) > 1 and lead is not None:
            groups[lead] = (lead, *(b for b in inner if b != lead))
    return groups, {e: l for l, es in groups.items() for e in es}


def wrapper(entry, leader):
    return (f"void f_{leader:x}_x(Ctx *restrict c, uint32_t entry);\n"
            f"void f_{entry:x}(Ctx *restrict c) {{ f_{leader:x}_x(c,0x{entry:x}u); }}\n")


def dispatch(entries):
    return ("switch (entry) { " + " ".join(f"case 0x{e:x}u: goto L{e:x};" for e in entries[1:])
            + f" default: goto L{entries[0]:x}; }}")


def diet_nodes(nodes, entries, done):
    """Effects of a shared body for DietABI.rewrite: every return reads the fields the literal epilogue stores, and the
    leader has an edge to each other entry, so dirty fields and liveness cover paths that start there."""
    out = dict(nodes)
    for a, (reads, defs, writes, succ, edge, target) in nodes.items():
        if edge == "ret":
            out[a] = (reads | (done & ~defs), defs, writes, succ, edge, target)
    lead = entries[0]
    reads, defs, writes, succ, edge, target = out[lead]
    if edge is None:
        out[lead] = (reads, defs, writes, (*succ, *entries[1:]), edge, target)
    return out
