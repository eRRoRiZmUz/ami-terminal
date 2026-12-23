/** Split panes as a tree. A leaf is anything that isn't a Split. */
export class Split<T> {
  dir: "row" | "col";
  ratio: number;
  a: Tree<T>;
  b: Tree<T>;
  constructor(dir: "row" | "col", ratio: number, a: Tree<T>, b: Tree<T>) {
    this.dir = dir;
    this.ratio = ratio;
    this.a = a;
    this.b = b;
  }
}
export type Tree<T> = T | Split<T>;

export function leaves<T>(tree: Tree<T>): T[] {
  return tree instanceof Split ? [...leaves(tree.a), ...leaves(tree.b)] : [tree];
}

/** The tree without `leaf`, or null when it was the only one. */
export function without<T>(tree: Tree<T>, leaf: T): Tree<T> | null {
  if (!(tree instanceof Split)) return tree === leaf ? null : tree;
  const a = without(tree.a, leaf);
  const b = without(tree.b, leaf);
  if (a === null || b === null) return a ?? b;
  tree.a = a;
  tree.b = b;
  return tree;
}

/** Put `added` beside `leaf`. */
export function split<T>(tree: Tree<T>, leaf: T, added: T, dir: "row" | "col"): Tree<T> {
  if (!(tree instanceof Split)) return tree === leaf ? new Split<T>(dir, 0.5, leaf, added) : tree;
  tree.a = split(tree.a, leaf, added, dir);
  tree.b = split(tree.b, leaf, added, dir);
  return tree;
}

export function map<T, U>(tree: Tree<T>, f: (leaf: T) => U): Tree<U> {
  return tree instanceof Split ? new Split(tree.dir, tree.ratio, map(tree.a, f), map(tree.b, f)) : f(tree);
}
