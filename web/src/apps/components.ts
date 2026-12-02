import { element, type AppInstance } from "../shared";
import * as UI from "../ui";
import * as G from "../ui/glisse";

const choices = [
  { value: "list", label: "List" },
  { value: "grid", label: "Grid" },
  { value: "columns", label: "Columns" },
];

function sample(title: string, ...items: UI.View[]) {
  return UI.VStack({ alignment: "leading", spacing: 8 },
    new UI.View(() => element("h2", undefined, title)), ...items,
  ).className("glisse-gallery-demo");
}

export function mount(host: HTMLElement): AppInstance {
  const clear = UI.state(false);
  const mode = UI.state("list");
  const name = UI.state("");
  const search = UI.state("");
  const city = UI.state("");
  const compact = UI.state(false);
  const level = UI.state(55);
  const sidebar = UI.state(true);
  const page = UI.state("drafts");
  const action = UI.state("No action yet");
  const dialog = UI.state(false), modal = UI.state(false), sheet = UI.state(false);
  const actions = () => [
    { label: "Duplicate", action: () => { action.value = "Duplicated"; } },
    { label: "Archive", action: () => { action.value = "Archived"; } },
    null,
    { label: "Delete", action: () => { dialog.value = true; }, danger: true },
  ];
  return UI.mount(host, G.TabBar([
    { label: "Controls", content: UI.VStack({ spacing: 0 },
      UI.HStack(G.Glass(UI.Text("Liquid glass").font("headline"), { variant: () => clear.value ? "clear" : "regular" }))
        .className("glisse-gallery-stage"),
      G.Switch("Clear glass", clear.binding).padding(6),
      UI.Group(
        sample("Actions", G.Button("Reset", () => { name.value = ""; city.value = ""; search.value = ""; level.value = 55; mode.value = "list"; }),
          G.Button("Edit name", () => { modal.value = true; }, { variant: "filled" }), G.Menu("More", actions),
          G.ContextMenu("Example document", UI.Text("Example document"), actions),
          UI.Text(() => action.value).attribute("role", "status")),
        sample("Fields", G.Input("Name", name.binding), G.SearchField("Search", search.binding),
          G.Combobox("City", city.binding, ["Hanoi", "Lisbon", "Paris", "Tokyo"])),
        sample("Selection", G.SegmentedControl("Layout", choices, mode.binding), G.RadioGroup("Layout options", choices, mode.binding),
          G.Select("Layout picker", mode.binding, choices), G.Checkbox("Compact rows", compact.binding)),
        sample("Progress", G.Slider("Level", level.binding, [0, 100], 1),
          G.Stepper(() => `Level: ${level.value}%`, level.binding, [0, 100]),
          G.Progress("Current level", () => level.value, 100), G.Spinner("Loading preview")),
      ).className("glisse-gallery-grid"),
    ).className("glisse-gallery-controls") },
    { label: "Layout", content: G.Sidebar("Folders", UI.Group(
      G.SidebarHeader(G.ToolbarTitle("Folders")),
      G.SidebarContent(G.SidebarGroup(G.SidebarGroupLabel("Local"), G.SidebarMenu(
        G.SidebarMenuItem(G.SidebarMenuButton("Drafts", "drafts", page.binding), G.SidebarMenuBadge("4")),
        G.SidebarMenuItem(G.SidebarMenuButton("Archive", "archive", page.binding)),
      ))),
    ), UI.VStack({ alignment: "leading", spacing: 8 },
      G.Toolbar(G.ToolbarItemGroup("navigation", G.Button("Drafts", () => { page.value = "drafts"; }, { variant: "plain" }),
        G.Button("Archive", () => { page.value = "archive"; }, { variant: "plain" }))),
      G.ToolbarTitle(() => page.value === "drafts" ? "Drafts" : "Archive"),
      G.ScrollArea(UI.VStack({ alignment: "leading", spacing: 12 },
        ...Array.from({ length: 14 }, (_, i) => UI.Text(() => `${page.value === "drafts" ? "Draft" : "Archived document"} ${i + 1}`)),
      ), { bar: 12, foot: 12 }).className("glisse-gallery-scroll"),
    ), sidebar.binding) },
    { label: "Overlays", content: sample("Presentations",
      UI.HStack({ spacing: 8 }, G.Button("Open dialog", () => { dialog.value = true; }),
        G.Button("Open modal", () => { modal.value = true; }), G.Button("Open sheet", () => { sheet.value = true; }))
        .className("glisse-gallery-details"),
    ) },
  ], undefined, { label: "Component examples" }).className("glisse-gallery")
    .modifier(tabs => {
      tabs.append(
        G.Dialog("Delete document?", dialog.binding, "You can’t undo this action.", [
          G.Modal.Close("Cancel"), G.Button("Delete", () => { action.value = "Deleted"; dialog.value = false; }, { variant: "filled" }),
        ]).render(),
        G.Modal("Edit name", modal.binding, UI.VStack({ spacing: 12 },
          G.Modal.Header(G.Modal.Title("Edit name"), G.Modal.Close()),
          G.Modal.Body(G.Input("Document name", name.binding)), G.Modal.Footer(G.Modal.Close("Done")),
        )).render(),
        G.Sheet("Document details", sheet.binding, UI.VStack({ alignment: "leading", spacing: 12 },
          G.Modal.Title("Document details"), UI.Text(() => name.value || "Untitled document"),
          G.Modal.Close("Done"),
        ), { snapPoints: ["170px", 0.58] }).render(),
      );
      return tabs;
    }));
}
