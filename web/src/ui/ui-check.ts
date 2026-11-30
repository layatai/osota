// Browser check for the SDK core (Bun has no DOM). Run it with:
//   npx esbuild src/ui/ui-check.ts --bundle --format=esm --loader:.css=css --outfile=/tmp/ui-check.js
// then import that file from any page and read `window.uiCheck`: every value should be true.
import { Button, ForEach, mount, state, Text, TextField, Toggle, VStack } from "./index";

const results: Record<string, boolean> = {};
const host = document.createElement("div");
document.body.append(host);

// Text follows State.
const count = state(0);
let rowRenders = 0;
const items = state(["a", "b"]);
const name = state("x");
const on = state(false);
const view = VStack(
  Text(() => `n=${count.value}`),
  Text("inner").background("red").padding(4),        // padding after background: wraps
  Text("same").padding(4).background("blue"),        // background after padding: same element
  ForEach(() => items.value, (item) => { rowRenders++; return Text(() => `${item}${count.value}`); }),
  TextField("Name", name.binding),
  Toggle("On", on.binding),
  Button("inc", () => { count.value++; }),
);
const { element, dispose } = mount(host, view);
const kids = [...element.children] as HTMLElement[];

count.value = 2;
results.textBinding = kids[0].textContent === "n=2";
results.orderWraps = kids[1].className === "ui-box" && kids[1].style.paddingTop === "4px" && (kids[1].firstElementChild as HTMLElement).style.background === "red";
results.orderSameElement = kids[2].className === "ui-text" && kids[2].style.paddingTop === "4px" && kids[2].style.background === "blue";
results.rowsTrackState = element.textContent!.includes("a2") && element.textContent!.includes("b2");

const oldRow = [...element.querySelectorAll(".ui-text")].find((n) => n.textContent === "a2")!;
const before = rowRenders;
items.value = ["c"];
results.listReplaced = element.textContent!.includes("c2") && !element.textContent!.includes("a2") && rowRenders === before + 1;
// Old rows must not keep reacting: changing count re-renders no list rows, only updates "c".
count.value = 3;
results.oldRowsDisposed = oldRow.textContent === "a2" && element.textContent!.includes("c3");

const input = element.querySelector("input.ui-text-field") as HTMLInputElement;
input.value = "typed";
input.dispatchEvent(new Event("input"));
results.textFieldWritesBinding = name.value === "typed";
name.value = "from state";
results.textFieldReadsBinding = input.value === "from state";

const toggle = element.querySelector("input[role=switch]") as HTMLInputElement;
toggle.click();
results.toggleBinding = on.value === true;

(element.querySelector("button") as HTMLButtonElement).click();
results.buttonAction = count.value === 4;

const detached = kids[0];
dispose();
count.value = 99;
results.disposeStopsUpdates = detached.textContent === "n=4" && !host.contains(element);

// Codex review: rows reading the same State as the list must not resurrect after replacement.
{
  const list = state([1, 2]);
  const { element: el, dispose: done } = mount(document.createElement("div"), ForEach(() => list.value, (n) => Text(() => `${n}/${list.value.length}`)));
  const stale = el.firstElementChild as HTMLElement;
  list.value = [1, 2, 3];
  list.value = [4];
  done();
  list.value = [5, 6];
  results.replacedRowsStayDisposed = stale.textContent === "1/2" && el.textContent === "4/1";
}
// Codex review: .disabled reaches the input inside a Toggle.
{
  const flag = state(false);
  const off = state(true);
  const { element: el, dispose: done } = mount(host, Toggle("Off", flag.binding).disabled(() => off.value));
  const box = el.querySelector("input") as HTMLInputElement;
  box.click();
  results.disabledToggleInert = box.disabled && flag.value === false;
  off.value = false;
  box.click();
  results.reenabledToggleWorks = !box.disabled && flag.value === true;
  done();
}

(window as unknown as { uiCheck: unknown }).uiCheck = results;
console.table(results);
