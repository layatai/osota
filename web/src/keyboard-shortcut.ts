import type { Shortcut } from "./shared";

const order = ["control", "option", "shift", "command"] as const;
const glyphs = { command: "⌘", shift: "⇧", option: "⌥", control: "⌃" };
const ariaModifiers = { command: "Meta", shift: "Shift", option: "Alt", control: "Control" };
const glyphKeys: Record<string, string> = { enter: "↩", backspace: "⌫", delete: "⌦", escape: "⎋", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", " ": "Space" };
const spokenKeys: Record<string, string> = { arrowup: "Up Arrow", arrowdown: "Down Arrow", arrowleft: "Left Arrow", arrowright: "Right Arrow", backspace: "Backspace", enter: "Return", escape: "Escape", delete: "Delete", " ": "Space" };

export function formatShortcut({ key, modifiers }: Shortcut): string {
  return order.filter(m => modifiers.includes(m)).map(m => glyphs[m]).join("") + (glyphKeys[key.toLowerCase()] ?? key.toUpperCase());
}

export function describeShortcut({ key, modifiers }: Shortcut): string {
  return [...order.filter(m => modifiers.includes(m)), spokenKeys[key.toLowerCase()] ?? key.toUpperCase()].join(" + ");
}

export function ariaShortcut({ key, modifiers }: Shortcut): string {
  return [...order.filter(m => modifiers.includes(m)).map(m => ariaModifiers[m]), key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key].join("+");
}
