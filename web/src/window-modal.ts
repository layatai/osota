type ModalMember = { key: string; modalFor?: string; z: number };

export function modalStack<T extends ModalMember>(windows: ReadonlyMap<string, T>, target: T): T[] {
  const stack = [target];
  const seen = new Set([target.key]);
  for (let current = target; current.modalFor;) {
    const parent = windows.get(current.modalFor);
    if (!parent || seen.has(parent.key)) break;
    seen.add(parent.key);
    stack.unshift(parent);
    current = parent;
  }
  for (;;) {
    const front = stack.at(-1)!;
    let child: T | undefined;
    for (const win of windows.values()) {
      if (win.modalFor === front.key && !seen.has(win.key) && (!child || win.z > child.z)) child = win;
    }
    if (!child) return stack;
    seen.add(child.key);
    stack.push(child);
  }
}
