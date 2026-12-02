import { element } from "../../shared";
import * as UI from "../index";
import { Button, refract } from "./controls";

type Presentation = { dismissible?: boolean };

function presentation(kind: "dialog" | "modal" | "sheet", label: string, open: UI.Binding<boolean>, content: UI.View, { dismissible = true }: Presentation, description?: string) {
  return new UI.View(() => {
    const dialog = element("dialog", `glisse-glass glisse-overlay glisse-${kind}`);
    dialog.setAttribute("aria-label", label);
    if (kind === "dialog" && !dismissible) dialog.setAttribute("role", "alertdialog");
    if (description) dialog.setAttribute("aria-description", description);
    dialog.append(content.render());
    let disposed = false;
    const sync = () => {
      if (disposed || !dialog.isConnected) return;
      if (open.get() && !dialog.open) dialog.showModal();
      if (!open.get() && dialog.open) dialog.close();
    };
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (dismissible) open.set(false);
    });
    dialog.addEventListener("close", () => { if (!disposed && !dialog.open && open.get()) open.set(false); });
    dialog.addEventListener("click", event => {
      if (!dismissible || event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) open.set(false);
    });
    return new UI.View(() => dialog).modifier(refract).onAppear(sync).onChange(() => open.get(), sync).onDisappear(() => {
      disposed = true;
      if (dialog.open) dialog.close();
    }).render();
  });
}

export function Dialog(title: string, open: UI.Binding<boolean>, description: string, actions: UI.View[], options: Presentation = {}) {
  return presentation("dialog", title, open, UI.VStack({ alignment: "leading", spacing: 8 },
    ModalTitle(title), UI.Text(description), ModalFooter(...actions),
  ), options, description);
}

export const ModalTitle = (title: string) => new UI.View(() => element("h2", "glisse-overlay-title", title));
export const ModalHeader = (...items: UI.View[]) => UI.HStack({ spacing: 8 }, ...items).className("glisse-overlay-header");
export const ModalAction = (action: UI.View) => UI.HStack(UI.Spacer(), action);
export const ModalBody = (...items: UI.View[]) => UI.ScrollView("vertical", ...items).className("glisse-overlay-body");
export const ModalFooter = (...items: UI.View[]) => UI.HStack({ spacing: 8 }, UI.Spacer(), ...items).className("glisse-overlay-footer");
export function ModalClose(label = "Close") {
  return new UI.View(() => {
    const button = Button(label, () => button.closest("dialog")?.close(), { variant: "plain" }).render();
    return button;
  });
}

export const Modal = Object.assign(
  (label: string, open: UI.Binding<boolean>, content: UI.View, options: Presentation = {}) => presentation("modal", label, open, content, options),
  { Header: ModalHeader, Title: ModalTitle, Action: ModalAction, Close: ModalClose, Body: ModalBody, Footer: ModalFooter },
);

type SnapPoint = number | `${number}px`;

function sheetHandle(points: readonly SnapPoint[], open: UI.Binding<boolean>, dismissible: boolean) {
  return new UI.View(() => {
    const button = element("button", "glisse-sheet-handle");
    button.type = "button";
    button.setAttribute("aria-label", "Resize sheet");
    const viewport = () => window.visualViewport?.height ?? window.innerHeight;
    const heights = () => points.map(point => Math.min(viewport() - 24, typeof point === "number" ? viewport() * point : parseFloat(point))).sort((a, b) => a - b);
    const surface = () => button.closest<HTMLDialogElement>("dialog")!;
    let active = 0;
    let drag: { id: number; y: number; height: number } | undefined;
    const snap = (index: number) => {
      active = Math.min(points.length - 1, Math.max(0, index));
      surface().style.height = `${heights()[active]}px`;
    };
    let dragged = false;
    button.addEventListener("click", () => {
      if (!dragged) snap((active + 1) % points.length);
      dragged = false;
    });
    button.addEventListener("keydown", event => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      snap(active + (event.key === "ArrowUp" ? 1 : -1));
      event.preventDefault();
    });
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;
      dragged = false;
      drag = { id: event.pointerId, y: event.clientY, height: surface().offsetHeight };
      button.setPointerCapture(event.pointerId);
    });
    const targetHeight = (y: number) => drag!.height + drag!.y - y;
    button.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      dragged ||= Math.abs(drag.y - event.clientY) >= 4;
      if (dragged) surface().style.height = `${Math.max(72, targetHeight(event.clientY))}px`;
    });
    button.addEventListener("pointerup", event => {
      if (drag?.id !== event.pointerId) return;
      const target = targetHeight(event.clientY);
      drag = undefined;
      if (!dragged) return;
      const sizes = heights();
      if (dismissible && target < sizes[0] - 44) open.set(false);
      snap(sizes.reduce((best, height, index) => Math.abs(height - target) < Math.abs(sizes[best] - target) ? index : best, 0));
    });
    const cancel = () => { if (drag) { drag = undefined; snap(active); } dragged = false; };
    button.addEventListener("pointercancel", cancel);
    button.addEventListener("lostpointercapture", () => { if (drag) cancel(); });
    return new UI.View(() => button).onAppear(() => { if (button.isConnected) snap(active); })
      .onChange(() => open.get(), shown => { if (shown) snap(active); }).render();
  });
}

export function Sheet(label: string, open: UI.Binding<boolean>, content: UI.View, options: Presentation & { snapPoints?: readonly SnapPoint[] } = {}) {
  const points = options.snapPoints?.filter(point => (typeof point === "number" ? point : parseFloat(point)) > 0);
  return presentation("sheet", label, open, UI.VStack({ spacing: 0 },
    points?.length ? sheetHandle(points, open, options.dismissible ?? true) : null, ModalBody(content),
  ), options);
}
