import { defineConfig } from "vite";
import { version } from "../package.json" with { type: "json" };

// The website. Relative paths, so it works on GitHub Pages and on its own domain.
export default defineConfig({ base: "./", define: { __VERSION__: JSON.stringify(version) }, build: { target: "safari15" } });
