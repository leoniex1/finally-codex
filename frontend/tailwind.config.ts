import type { Config } from "tailwindcss";
export default { content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"], theme: { extend: { colors: { terminal: "#0d1117", panel: "#131a23", accent: "#ecad0a", primary: "#209dd7", purple: "#753991" } } }, plugins: [] } satisfies Config;
