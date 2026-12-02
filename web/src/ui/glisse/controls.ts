import { bindContextMenu, showContextMenu, type MenuItem } from "../../context-menu";
import { element } from "../../shared";
import * as UI from "../index";
import { attachRefraction } from "./refraction";

export function Glass(content: UI.View, options: { variant?: UI.Value<"regular" | "clear">; tint?: string } = {}): UI.View {
  return new UI.View(() => {
    const surface = element("div", "glisse-glass");
    if (options.tint) surface.style.setProperty("--glisse-tint", options.tint);
    surface.append(content.render());
    return surface;
  }).attribute("data-glisse-variant", options.variant ?? "regular").modifier(refract);
}

// Capture cleanup in each render's scope, not in the reusable View description.
export function refract(surface: HTMLElement): HTMLElement {
  const dispose = attachRefraction(surface);
  return new UI.View(() => surface).onDisappear(dispose).render();
}

export function Button(label: UI.Value<string> | UI.View, action: () => void, options: { variant?: "glass" | "filled" | "plain"; role?: UI.ButtonRole } = {}): UI.View {
  return UI.Button(label, action, options).className(`glisse-button glisse-button--${options.variant ?? "glass"}`);
}

const decorate = (menu: HTMLElement) => {
  menu.classList.add("glisse-glass", "glisse-menu");
  return attachRefraction(menu);
};

export function Menu(label: string, items: () => MenuItem[]): UI.View {
  return new UI.View(() => {
    let close: ReturnType<typeof showContextMenu>;
    const open = () => {
      if (trigger.getAttribute("aria-expanded") === "true") close?.(true);
      else close = showContextMenu(trigger, label, items(), undefined, { align: "end", decorate });
    };
    const trigger = Button(label, open).attribute("aria-haspopup", "menu").attribute("aria-expanded", "false")
      .onDisappear(() => close?.()).render();
    trigger.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      open();
    });
    return trigger;
  });
}

export function ContextMenu(label: string, content: UI.View, items: () => MenuItem[]): UI.View {
  return new UI.View(() => {
    const trigger = UI.Group(content).className("glisse-context").attribute("tabindex", "0").accessibilityLabel(label).render();
    trigger.setAttribute("role", "group");
    const dispose = bindContextMenu(trigger, label, items, { decorate });
    return new UI.View(() => trigger).onDisappear(dispose).render();
  });
}

export const Switch = (label: string, value: UI.Binding<boolean>) => UI.Toggle(label, value).className("glisse-switch");
export const Checkbox = (label: string, value: UI.Binding<boolean>) => UI.Toggle(label, value).className("glisse-checkbox")
  .modifier(node => {
    const check = node.querySelector("input")!;
    check.className = "";
    check.removeAttribute("role");
    return node;
  });

export type Choice = { value: string; label: string; disabled?: boolean };

function choices(label: string, items: readonly Choice[], selection: UI.Binding<string>, style: string) {
  return new UI.View(() => {
    const group = element("fieldset", `glisse-choices ${style}`);
    group.append(element("legend", style === "glisse-segments" ? "glisse-visually-hidden" : undefined, label));
    // Native radio navigation needs a unique name even when several groups have the same label.
    const name = `glisse-choice-${++nextGroup}`;
    for (const item of items) {
      const radio = element("input");
      radio.type = "radio";
      radio.name = name;
      radio.value = item.value;
      radio.disabled = Boolean(item.disabled);
      radio.checked = selection.get() === item.value;
      radio.addEventListener("change", () => { if (radio.checked) selection.set(item.value); });
      const row = element("label");
      row.append(radio, element("span", undefined, item.label));
      group.append(new UI.View(() => row).onChange(() => selection.get(), value => {
        radio.checked = value === item.value;
      }).render());
    }
    return group;
  });
}
let nextGroup = 0;

export const SegmentedControl = (label: string, items: readonly Choice[], value: UI.Binding<string>) => choices(label, items, value, "glisse-segments");
export const RadioGroup = (label: string, items: readonly Choice[], value: UI.Binding<string>) => choices(label, items, value, "glisse-radio");

export function Select(label: string, value: UI.Binding<string>, items: readonly Choice[]) {
  return UI.Picker(label, value, [...items]).className("glisse-field").modifier(node => {
    for (const [index, option] of [...(node as HTMLSelectElement).options].entries()) option.disabled = Boolean(items[index].disabled);
    return node;
  });
}

export const Input = (label: string, value: UI.Binding<string>, placeholder = label) => UI.TextField(placeholder, value)
  .accessibilityLabel(label).className("glisse-field");

export function SearchField(label: string, value: UI.Binding<string>) {
  return Input(label, value).attribute("type", "search").className("glisse-search");
}

export function Combobox(label: string, value: UI.Binding<string>, suggestions: readonly string[]) {
  // shortcut: native datalist accepts free text and uses the browser's suggestion UI; use an ARIA listbox for controlled choices.
  return new UI.View(() => {
    const id = `glisse-suggestions-${++nextGroup}`;
    const list = element("datalist");
    list.id = id;
    list.append(...suggestions.map(suggestion => new Option(suggestion, suggestion)));
    const wrapper = element("div", "glisse-combo");
    wrapper.append(Input(label, value).attribute("list", id).render(), list);
    return wrapper;
  });
}

export const Slider = (label: string, value: UI.Binding<number>, range?: [number, number], step?: number) => UI.Slider(value, range, step).accessibilityLabel(label).className("glisse-slider");
export const Stepper = (label: UI.Value<string>, value: UI.Binding<number>, range?: [number, number], step?: number) => UI.Stepper(label, value, range, step).className("glisse-stepper");
export const Progress = (label: string, value?: UI.Value<number>, max?: number) => UI.ProgressView(value, max).accessibilityLabel(label).className("glisse-progress");
export const Spinner = (label: string) => new UI.View(() => {
  const spinner = element("span", "glisse-spinner");
  spinner.setAttribute("role", "status");
  spinner.append(element("span", "glisse-visually-hidden", label));
  return spinner;
});
