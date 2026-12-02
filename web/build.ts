import { cp, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });

const build = await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  target: "browser",
  // Keep the manifest URL stable across releases for installed apps.
  naming: { asset: "[name].[ext]" },
  splitting: true,
  minify: true,
});

if (!build.success) {
  for (const message of build.logs) console.error(message);
  process.exit(1);
}

await cp("public", "dist", { recursive: true });
await cp("src/ui/glisse/LICENSE-GLISSE", "dist/LICENSE-GLISSE.txt");
